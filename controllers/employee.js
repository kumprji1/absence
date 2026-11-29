const User = require("../models/user");
const Event = require("../models/event");
const { validationResult } = require("express-validator");
const moment = require("moment");
const mongoose = require("mongoose");
const crypto = require("crypto");
const sortUtil = require("../utils/sortUtil");
const dateUtil = require("../utils/dateUtil");
const attendanceStats = require("../utils/attendanceStats");
const {
  WORKPLACES,
  WORKPLACE_IDS,
  WORKPLACE_LABELS,
} = require("../utils/workplaces");
const { isAdmin, isHead, canViewWorkplace } = require("../utils/roles");

const countActiveEmployees = workplace =>
  User.countDocuments({ workplace, isVerified: 1 });

const STATUS_LABELS = {
  0: "Čeká na schválení",
  1: "Schváleno",
  2: "Neschváleno",
  3: "Zrušeno",
};

const getLastStatus = event =>
  event.responses[event.responses.length - 1].status;

const countDaysInYear = (fromDate, toDate, year) => {
  const yearStart = new Date(year, 0, 1);
  const yearEnd = new Date(year, 11, 31, 23, 59, 59, 999);
  const start = fromDate < yearStart ? yearStart : fromDate;
  const end = toDate > yearEnd ? yearEnd : toDate;
  if (start > end) return 0;

  let count = 0;
  let current = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  const endDay = new Date(end.getFullYear(), end.getMonth(), end.getDate());
  while (current <= endDay) {
    count++;
    current = moment(current).add(1, "day").toDate();
  }
  return count;
};


const PASSWORD_RESET_VALID_MS = 24 * 60 * 60 * 1000;

const getPasswordResetLinkInfo = userDoc => {
  if (
    !userDoc.resetToken ||
    !userDoc.resetTokenExpiration ||
    userDoc.resetTokenExpiration <= Date.now()
  ) {
    return { passwordResetLink: null, passwordResetExpiresAt: null };
  }
  const baseUrl = (process.env.BACKEND_URL || "").replace(/\/$/, "");
  return {
    passwordResetLink: `${baseUrl}/reset/${userDoc.resetToken}`,
    passwordResetExpiresAt: dateUtil.getFormattedDateWithTime(
      userDoc.resetTokenExpiration
    ),
  };
};

const buildUserDetailViewData = async (userId, yearQuery) => {
  const userDoc = await User.findById(userId).select("-password");
  if (!userDoc) return null;

  const { passwordResetLink, passwordResetExpiresAt } =
    getPasswordResetLinkInfo(userDoc);

  const user = userDoc.toObject();
  delete user.resetToken;
  delete user.resetTokenExpiration;

  const allEvents = await Event.find({ userId }).sort({ fromDate: -1 });
  const currentYear = new Date().getFullYear();
  const yearsSet = new Set([currentYear]);
  allEvents.forEach(e => {
    yearsSet.add(e.fromDate.getFullYear());
    yearsSet.add(e.toDate.getFullYear());
  });
  const availableYears = [...yearsSet].sort((a, b) => b - a);

  let selectedYear = parseInt(yearQuery, 10);
  if (!selectedYear || !availableYears.includes(selectedYear)) {
    selectedYear = availableYears[0];
  }

  const yearStart = new Date(selectedYear, 0, 1);
  const yearEnd = new Date(selectedYear, 11, 31, 23, 59, 59, 999);

  const stats = {
    total: 0,
    approved: 0,
    rejected: 0,
    pending: 0,
    invalidated: 0,
    daysApproved: 0,
    daysCounted: 0,
  };

  const events = allEvents
    .filter(e => e.fromDate <= yearEnd && e.toDate >= yearStart)
    .map(event => {
      const status = getLastStatus(event);
      const daysInYear = countDaysInYear(
        event.fromDate,
        event.toDate,
        selectedYear
      );

      stats.total++;
      if (status === 1) {
        stats.approved++;
        stats.daysApproved += daysInYear;
      } else if (status === 2) stats.rejected++;
      else if (status === 3) stats.invalidated++;
      else stats.pending++;

      if (status !== 2 && status !== 3) {
        stats.daysCounted += daysInYear;
      }

      return {
        _id: event._id,
        description: event.description,
        isWorkAbsence: event.isWorkAbsence === true,
        fromFormatted: dateUtil.getFormattedDateWithTime(event.fromDate),
        toFormatted: dateUtil.getFormattedDateWithTime(event.toDate),
        daysInYear,
        status,
        statusLabel: STATUS_LABELS[status] || "Neznámý",
      };
    });

  return {
    user,
    events,
    stats,
    selectedYear,
    availableYears,
    workplaceLabel: WORKPLACE_LABELS[userDoc.workplace] || userDoc.workplace,
    passwordResetLink,
    passwordResetExpiresAt,
  };
};

const renderWorkplaceHome = (workplaceId) => (req, res, next) => {
  if (req.user.workplace !== "vse" && req.user.workplace !== workplaceId) {
    return next();
  }

  const dateNoow = moment().add(3600000, "ms").toDate();
  return Promise.all([
    Event.find({ toDate: { $gt: dateNoow }, access: workplaceId }),
    countActiveEmployees(workplaceId),
  ])
    .then(([events, numOfEmployees]) => {
      if (!events) return next();
      const sortedEvents = events.sort(sortUtil);
      const arrayOfDates = [];
      const formattedDatesFrom = [];
      const formattedDatesTo = [];

      for (let i = 0; i < sortedEvents.length; i++) {
        const fromDate = sortedEvents[i].fromDate;
        const toDate = sortedEvents[i].toDate;
        const lastStatus =
          sortedEvents[i].responses[sortedEvents[i].responses.length - 1].status;

        if (lastStatus !== 2 && lastStatus !== 3) {
          dateUtil.findDates(fromDate, toDate, allDatesOfEvent => {
            dateUtil.addToArrayOfDates(allDatesOfEvent, arrayOfDates);
          });
        }

        formattedDatesFrom.push(dateUtil.getFormattedDateWithTime(fromDate));
        formattedDatesTo.push(dateUtil.getFormattedDateWithTime(toDate));
      }

      return res.render("employee/home", {
        events: sortedEvents,
        workplaceOfEvent: workplaceId,
        workplaceOfUser: req.user.workplace,
        userIdAdded: req.user._id,
        dates: arrayOfDates,
        formatDatesFrom: formattedDatesFrom,
        formatDatesTo: formattedDatesTo,
        numOfEmployees,
        csrfToken: req.csrfToken(),
      });
    })
    .catch(err => console.log(err));
};

// směrovač na výpisy absencí, podle pracoviště uživatele
exports.getHome = (req, res) => {
  if (req.user.workplace === "vse") {
    return res.redirect(`/${WORKPLACE_IDS[0]}`);
  }
  if (WORKPLACE_IDS.includes(req.user.workplace)) {
    return res.redirect(`/${req.user.workplace}`);
  }
};

exports.getVrchlabi = renderWorkplaceHome("vrchlabi");
exports.getDvur = renderWorkplaceHome("dvur");
exports.getHradec = renderWorkplaceHome("hradec");
exports.getTrutnov = renderWorkplaceHome("trutnov");

exports.getEvent = (req, res, next) => {
  const eventId = req.params.eventId;
  Event.findOne({ _id: eventId })
    .then(eventDoc => {
      if (!eventDoc) return next();
      const isOwner =
        eventDoc.userId.toString() === req.user._id.toString();
      if (isOwner || canViewWorkplace(req.user, eventDoc.access)) {
        const lastStatus = getLastStatus(eventDoc);
        const dateOfCreate = dateUtil.getFormattedDateWithTime(
          eventDoc.createDate
        );
        const dateFrom = dateUtil.getFormattedDateWithTime(eventDoc.fromDate);
        const dateTo = dateUtil.getFormattedDateWithTime(eventDoc.toDate);

        const statusDates = eventDoc.responses
          .filter(r => r.status !== 0)
          .map(r => dateUtil.getFormattedDateWithTime(r.date));

        return res.render("employee/event", {
          event: eventDoc,
          datesOfResponses: statusDates,
          workplaceOfUser: req.user.workplace,
          createdAt: dateOfCreate,
          dateFrom,
          dateTo,
          canInvalidate: isOwner && lastStatus !== 3,
          canEditWorkAbsence: canViewWorkplace(req.user, eventDoc.access),
          csrfToken: req.csrfToken(),
        });
      }
      next();
    })
    .catch(err => console.log(err));
};

exports.getAddEvent = (req, res, next) => {
  const q = moment().add(3600000, "ms").toDate();
  const m = dateUtil.checkLength(q.getMonth() + 1);
  const d = dateUtil.checkLength(q.getDate());
  const y = dateUtil.checkLength(q.getFullYear());
  const dateFrom = `${y}-${m}-${d}T00:00`;
  const dateTo = `${y}-${m}-${d}T23:55`;

  res.render("employee/add-event", {
    workplaceOfUser: req.user.workplace,
    errorMessage: undefined,
    oldInput: undefined,
    oldWorkAbsence: false,
    dateFrom,
    dateTo,
    csrfToken: req.csrfToken(),
  });
};

exports.postAddEvent = async (req, res, next) => {
  const desc = req.body.description;
  const errors = validationResult(req);

  if (!errors.isEmpty()) {
    const q = moment().add(3600000, "ms").toDate();
    const m = dateUtil.checkLength(q.getMonth() + 1);
    const d = dateUtil.checkLength(q.getDate());
    const y = dateUtil.checkLength(q.getFullYear());
    const dateFrom = `${y}-${m}-${d}T00:00`;
    const dateTo = `${y}-${m}-${d}T23:55`;

    return res.render("employee/add-event", {
      workplaceOfUser: req.user.workplace,
      errorMessage: errors.array()[0].msg,
      oldInput: req.body.description,
      oldWorkAbsence: req.body.isWorkAbsence === "1",
      dateFrom,
      dateTo,
      csrfToken: req.csrfToken(),
    });
  }

  const idEvent = mongoose.Types.ObjectId();
  const dateNoow = moment().add(3600000, "ms").toDate();

  const event = new Event({
    _id: idEvent,
    createDate: dateNoow,
    fromDate: req.body.from,
    toDate: req.body.to,
    description: desc,
    isWorkAbsence: req.body.isWorkAbsence === "1",
    access: req.user.workplace,
    userId: req.user._id,
    firstNameWas: req.user.firstName,
    lastNameWas: req.user.lastName,
    emailOfCreator: req.user.email,
    responses: [{ status: 0 }],
  });

  try {
    await event.save();
    res.redirect("/");
  } catch (err) {
    console.log(err);
  }
};

exports.postResponse = async (req, res, next) => {
  if (!isAdmin(req.user)) {
    return res.redirect("/home");
  }

  const whoN = req.user.firstName;
  const whoL = req.user.lastName;
  const note = req.body.note;
  const eventId = req.body.eventId;
  const approve = req.body.approve;

  try {
    const eventDoc = await Event.findOne({ _id: eventId });
    if (!eventDoc) return next();

    const lastStatus =
      eventDoc.responses[eventDoc.responses.length - 1].status;
    if (lastStatus === 3) return res.redirect("/event/" + eventDoc._id);

    let response = {
      firstName: whoN,
      lastName: whoL,
      note,
      date: moment().add(3600000, "ms").toDate(),
    };

    if (approve === "yes") {
      response.status = 1;
      if (lastStatus === 1) return res.redirect("/event/" + eventDoc._id);
    } else {
      response.status = 2;
      if (lastStatus === 2) return res.redirect("/event/" + eventDoc._id);
    }

    eventDoc.responses.push(response);
    await eventDoc.save();
    res.redirect("/event/" + eventId);
  } catch (err) {
    console.log(err);
  }
};

exports.getStatistics = async (req, res, next) => {
  try {
    const availableYears = attendanceStats.getAvailableYears();
    let selectedYear = parseInt(req.query.year, 10);
    if (!selectedYear || !availableYears.includes(selectedYear)) {
      selectedYear = availableYears[0];
    }

    let workplaceFilter = req.query.workplace || "all";
    const headView = isHead(req.user);
    if (headView) {
      workplaceFilter = req.user.workplace;
    } else {
      const allowedWorkplaces = ["all", ...WORKPLACE_IDS];
      if (!allowedWorkplaces.includes(workplaceFilter)) {
        workplaceFilter = "all";
      }
    }

    const includeWorkAbsences = req.query.includeWork === "1";

    const userQuery = { isVerified: 1, workplace: { $ne: "vse" } };
    if (workplaceFilter !== "all") {
      userQuery.workplace = workplaceFilter;
    }

    const users = await User.find(userQuery).sort({
      lastName: 1,
      firstName: 1,
    });
    const userIds = users.map(u => u._id);

    const yearStart = new Date(selectedYear, 0, 1);
    const now = moment().add(3600000, "ms").toDate();
    const yearEnd =
      selectedYear === now.getFullYear()
        ? now
        : new Date(selectedYear, 11, 31, 23, 59, 59, 999);

    const events =
      userIds.length > 0
        ? await Event.find({
            userId: { $in: userIds },
            fromDate: { $lte: yearEnd },
            toDate: { $gte: yearStart },
          })
        : [];

    const eventsByUser = {};
    events.forEach(event => {
      const status = getLastStatus(event);
      if (status === 2 || status === 3) return;
      const id = event.userId.toString();
      if (!eventsByUser[id]) eventsByUser[id] = [];
      eventsByUser[id].push(event);
    });

    const userStats = users.map(user =>
      attendanceStats.buildUserAttendanceStats(
        user,
        eventsByUser[user._id.toString()] || [],
        selectedYear,
        { includeWorkAbsences }
      )
    );

    userStats.sort((a, b) => b.workHoursAbsent - a.workHoursAbsent);

    const round1 = value => Math.round(value * 10) / 10;
    const sumHours = key => userStats.reduce((s, u) => s + u[key], 0);

    const teamSummary = {
      userCount: userStats.length,
      totalWorkHoursAbsent: round1(sumHours("workHoursAbsent")),
      totalPersonalHours: round1(sumHours("personalWorkHours")),
      totalWorkAbsenceHours: round1(sumHours("workAbsenceHours")),
      avgWorkHoursAbsent:
        userStats.length > 0
          ? round1(sumHours("workHoursAbsent") / userStats.length)
          : 0,
      avgAbsenceRate:
        userStats.length > 0
          ? round1(sumHours("absenceRate") / userStats.length)
          : 0,
    };

    res.render("employee/statistics", {
      userStats,
      teamSummary,
      selectedYear,
      availableYears,
      workplaceFilter,
      workplaceOptions: [
        { id: "all", label: "Všechna pracoviště" },
        ...WORKPLACES,
      ],
      ratings: attendanceStats.ATTENDANCE_RATINGS,
      workplaceLabels: WORKPLACE_LABELS,
      workHoursPerDay: attendanceStats.HOURS_PER_WORKDAY,
      workplaceOfUser: req.user.workplace,
      activePage: "statistics",
      includeWorkAbsences,
      lockWorkplace: headView,
      csrfToken: req.csrfToken(),
    });
  } catch (err) {
    console.log(err);
    res.redirect(isAdmin(req.user) ? "/users" : "/home");
  }
};

exports.getUserDetail = async (req, res, next) => {
  const userId = req.params.userId;
  const admin = isAdmin(req.user);
  const fallback = admin ? "/users" : "/statistics";
  if (!mongoose.Types.ObjectId.isValid(userId)) {
    return res.redirect(fallback);
  }

  try {
    const data = await buildUserDetailViewData(userId, req.query.year);
    if (!data) return res.redirect(fallback);

    if (
      isHead(req.user) &&
      (data.user.isVerified !== 1 ||
        !canViewWorkplace(req.user, data.user.workplace))
    ) {
      return res.redirect("/statistics");
    }

    res.render("employee/user-detail", {
      ...data,
      workplaceOfUser: req.user.workplace,
      csrfToken: req.csrfToken(),
      linkGenerated: req.query.linkGenerated === "1",
      canManageAccount: admin,
      backHref: admin ? "/users" : "/statistics",
      backLabel: admin ? "Zpět na seznam uživatelů" : "Zpět na statistiky",
    });
  } catch (err) {
    console.log(err);
    res.redirect(fallback);
  }
};

exports.postGeneratePasswordLink = async (req, res, next) => {
  const userId = req.params.userId;
  const year = req.body.year;

  if (!mongoose.Types.ObjectId.isValid(userId)) {
    return res.redirect("/users");
  }

  try {
    const user = await User.findById(userId);
    if (!user) return res.redirect("/users");

    const token = crypto.randomBytes(32).toString("hex");
    user.resetToken = token;
    user.resetTokenExpiration = new Date(Date.now() + PASSWORD_RESET_VALID_MS);
    await user.save();

    const yearParam = year ? `?year=${year}&` : "?";
    return res.redirect(`/users/${userId}${yearParam}linkGenerated=1`);
  } catch (err) {
    console.log(err);
    res.redirect("/users");
  }
};

exports.getUsers = (req, res, next) => {
  User.find()
    .sort({ lastName: 1, firstName: 1 })
    .select("-password -resetToken")
    .then(users => {
      res.render("employee/users", {
        users,
        workplaceOfUser: req.user.workplace,
        currentUserId: req.user._id.toString(),
        csrfToken: req.csrfToken(),
      });
    })
    .catch(err => {
      console.log(err);
    });
};

exports.postUserVerified = (req, res, next) => {
  const userId = req.body.userId;
  const isVerified = parseInt(req.body.isVerified, 10);

  if (isVerified !== 0 && isVerified !== 1) {
    return res.redirect("/users");
  }
  if (userId === req.user._id.toString()) {
    return res.redirect("/users");
  }

  User.findById(userId)
    .then(user => {
      if (!user || user.workplace === "vse") {
        return res.redirect("/users");
      }
      user.isVerified = isVerified;
      return user.save();
    })
    .then(() => res.redirect("/users"))
    .catch(err => {
      console.log(err);
      res.redirect("/users");
    });
};

exports.postUserWorkplace = (req, res, next) => {
  const userId = req.body.userId;
  const workplace = req.body.workplace;
  const allowed = WORKPLACE_IDS;

  if (!allowed.includes(workplace)) {
    return res.redirect("/users");
  }
  if (userId === req.user._id.toString()) {
    return res.redirect("/users");
  }

  User.findById(userId)
    .then(user => {
      if (!user || user.workplace === "vse") {
        return res.redirect("/users");
      }
      user.workplace = workplace;
      return user.save();
    })
    .then(() => res.redirect("/users"))
    .catch(err => {
      console.log(err);
      res.redirect("/users");
    });
};

exports.postUserRole = (req, res, next) => {
  const userId = req.body.userId;
  const role = req.body.role;

  if (role !== "employee" && role !== "head") {
    return res.redirect("/users");
  }
  if (userId === req.user._id.toString()) {
    return res.redirect("/users");
  }

  User.findById(userId)
    .then(user => {
      if (!user || user.workplace === "vse") return null;
      if (role === "head" && !WORKPLACE_IDS.includes(user.workplace)) return null;
      user.role = role;
      return user.save();
    })
    .then(() => res.redirect("/users"))
    .catch(err => {
      console.log(err);
      res.redirect("/users");
    });
};

exports.postWorkAbsence = async (req, res, next) => {
  const eventId = req.params.eventId;
  if (!mongoose.Types.ObjectId.isValid(eventId)) {
    return res.redirect("/home");
  }

  try {
    const eventDoc = await Event.findById(eventId);
    if (!eventDoc) return next();
    if (!canViewWorkplace(req.user, eventDoc.access)) {
      return res.redirect("/home");
    }
    eventDoc.isWorkAbsence = req.body.isWorkAbsence === "1";
    await eventDoc.save();
    res.redirect("/event/" + eventId);
  } catch (err) {
    console.log(err);
    res.redirect("/event/" + eventId);
  }
};

exports.postInvalidate = async (req, res, next) => {
  const whoN = req.user.firstName;
  const whoL = req.user.lastName;
  const note = req.body.note;
  const eventId = req.body.eventId;

  try {
    const eventDoc = await Event.findOne({ _id: eventId });
    if (!eventDoc) return next();
    if (eventDoc.userId.toString() !== req.user._id.toString()) {
      return res.redirect("/home");
    }

    eventDoc.responses.push({
      firstName: whoN,
      lastName: whoL,
      note,
      date: moment().add(3600000, "ms").toDate(),
      status: 3,
    });

    await eventDoc.save();
    res.redirect("/event/" + eventId);
  } catch (err) {
    console.log(err);
  }
};
