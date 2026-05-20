const User = require("../models/user");
const Event = require("../models/event");
const { validationResult } = require("express-validator");
const moment = require("moment");
const mongoose = require("mongoose");
const crypto = require("crypto");
const sortUtil = require("../utils/sortUtil");
const dateUtil = require("../utils/dateUtil");
const attendanceStats = require("../utils/attendanceStats");

const { Resend } = require("resend");
const resend = new Resend(process.env.RESEND_API_KEY);
const FROM = `Acme <onboarding@resend.dev>`;

const countActiveEmployees = workplace =>
  User.countDocuments({ workplace, isVerified: 1 });

const STATUS_LABELS = {
  0: "Čeká na schválení",
  1: "Schváleno",
  2: "Neschváleno",
  3: "Zrušeno",
};

const WORKPLACE_LABELS = {
  vse: "Vše (admin)",
  caslav: "Čáslav",
  kutna_hora: "Kutná Hora",
  hradec: "Hradec",
  trutnov: "Trutnov",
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
  const userDoc = await User.findById(userId).select("-password -registrationToken");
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

const sendMail = async (to, subject, html) => {
  try {
    await resend.emails.send({
      from: FROM,
      to,
      subject,
      html,
    });
  } catch (err) {
    console.log("Mail send error:", err);
  }
};

// směrovač na výpisy absencí, podle pracoviště uživatele
exports.getHome = (req, res, next) => {
  if (req.user.workplace === "caslav" || req.user.workplace === "vse") {
    return res.redirect("/caslav");
  }
  if (req.user.workplace === "kutna_hora") {
    return res.redirect("/kutna_hora");
  }
  if (req.user.workplace === "hradec") {
    return res.redirect("/hradec");
  }
  if (req.user.workplace === "trutnov") {
    return res.redirect("/trutnov");
  }
};

exports.getCaslav = (req, res, next) => {
  if (req.user.workplace === "vse" || req.user.workplace === "caslav") {
    let dateNoow = moment().add(3600000, "ms").toDate();
    return Promise.all([
      Event.find({ toDate: { $gt: dateNoow }, access: "caslav" }),
      countActiveEmployees("caslav"),
    ]).then(([events, numOfEmployees]) => {
        if (!events) return next();
        const sortedEvents = events.sort(sortUtil);
        const arrayOfDates = [];
        const formattedDatesFrom = [];
        const formattedDatesTo = [];

        for (let i = 0; i < sortedEvents.length; i++) {
          const fromDate = sortedEvents[i].fromDate;
          const toDate = sortedEvents[i].toDate;

          const lastStatus =
            sortedEvents[i].responses[sortedEvents[i].responses.length - 1]
              .status;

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
          workplaceOfEvent: "caslav",
          workplaceOfUser: req.user.workplace,
          userIdAdded: req.user._id,
          dates: arrayOfDates,
          formatDatesFrom: formattedDatesFrom,
          formatDatesTo: formattedDatesTo,
          numOfEmployees,
          csrfToken: req.csrfToken(),
        });
      }
    );
  }
  next();
};

exports.getKutnaHora = (req, res, next) => {
  if (req.user.workplace === "vse" || req.user.workplace === "kutna_hora") {
    let dateNoow = moment().add(3600000, "ms").toDate();
    return Promise.all([
      Event.find({ toDate: { $gt: dateNoow }, access: "kutna_hora" }),
      countActiveEmployees("kutna_hora"),
    ])
      .then(([events, numOfEmployees]) => {
        const sortedEvents = events.sort(sortUtil);
        const arrayOfDates = [];
        const formattedDatesFrom = [];
        const formattedDatesTo = [];

        for (let i = 0; i < sortedEvents.length; i++) {
          const fromDate = sortedEvents[i].fromDate;
          const toDate = sortedEvents[i].toDate;

          const lastStatus =
            sortedEvents[i].responses[sortedEvents[i].responses.length - 1]
              .status;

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
          workplaceOfEvent: "kutna_hora",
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
  }
  next();
};

exports.getEvent = (req, res, next) => {
  const eventId = req.params.eventId;
  Event.findOne({ _id: eventId })
    .then(eventDoc => {
      if (!eventDoc) return next();
      if (
        eventDoc.userId.toString() === req.user._id.toString() ||
        req.user.workplace === "vse"
      ) {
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
    access: req.user.workplace,
    userId: req.user._id,
    firstNameWas: req.user.firstName,
    lastNameWas: req.user.lastName,
    emailOfCreator: req.user.email,
    responses: [{ status: 0 }],
  });

  try {
    const saved = await event.save();
    if (saved) {
      res.redirect("/");

      let workplaceName = "";
      if (req.user.workplace === "caslav") workplaceName = "Čáslav";
      else if (req.user.workplace === "kutna_hora") workplaceName = "Kutná Hora";

      await sendMail(
        process.env.RECEIVING_EMAIL,
        "Nová absence",
        `<p>Byla přidána nová absence.</p>
         <p>Pracoviště: ${workplaceName}</p>
         <p>Pro detail klikni <a href="${process.env.BACKEND_URL}/event/${idEvent}">zde</a></p>`
      );
    }
  } catch (err) {
    console.log(err);
  }
};

exports.postResponse = async (req, res, next) => {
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

    let subjectOfMail = "";
    let schvalNeschval = "";
    let sendTo = eventDoc.emailOfCreator;

    if (approve === "yes") {
      response.status = 1;
      subjectOfMail = "Absence schválena";
      schvalNeschval = "SCHVÁLENA.";
      if (lastStatus === 1) return res.redirect("/event/" + eventDoc._id);
    } else {
      response.status = 2;
      subjectOfMail = "Absence neschválena";
      schvalNeschval = "NESCHVÁLENA.";
      if (lastStatus === 2) return res.redirect("/event/" + eventDoc._id);
    }

    eventDoc.responses.push(response);
    await eventDoc.save();

    res.redirect("/event/" + eventId);

    await sendMail(
      sendTo,
      subjectOfMail,
      `<p>Absence s důvodem: "${eventDoc.description}" byla ${schvalNeschval}</p>
       <p>Pro detail klikni <a href="${process.env.BACKEND_URL}/event/${eventId}">zde</a></p>`
    );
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
    const allowedWorkplaces = ["all", "caslav", "kutna_hora"];
    if (!allowedWorkplaces.includes(workplaceFilter)) {
      workplaceFilter = "all";
    }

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
        selectedYear
      )
    );

    userStats.sort((a, b) => b.workHoursAbsent - a.workHoursAbsent);

    const teamSummary = {
      userCount: userStats.length,
      totalWorkHoursAbsent:
        Math.round(
          userStats.reduce((s, u) => s + u.workHoursAbsent, 0) * 10
        ) / 10,
      avgWorkHoursAbsent:
        userStats.length > 0
          ? Math.round(
              (userStats.reduce((s, u) => s + u.workHoursAbsent, 0) /
                userStats.length) *
                10
            ) / 10
          : 0,
      avgAbsenceRate:
        userStats.length > 0
          ? Math.round(
              (userStats.reduce((s, u) => s + u.absenceRate, 0) /
                userStats.length) *
                10
            ) / 10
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
        { id: "caslav", label: "Čáslav" },
        { id: "kutna_hora", label: "Kutná Hora" },
      ],
      ratings: attendanceStats.ATTENDANCE_RATINGS,
      workplaceLabels: WORKPLACE_LABELS,
      workHoursPerDay: attendanceStats.HOURS_PER_WORKDAY,
      workplaceOfUser: req.user.workplace,
      activePage: "statistics",
      csrfToken: req.csrfToken(),
    });
  } catch (err) {
    console.log(err);
    res.redirect("/users");
  }
};

exports.getUserDetail = async (req, res, next) => {
  const userId = req.params.userId;
  if (!mongoose.Types.ObjectId.isValid(userId)) {
    return res.redirect("/users");
  }

  try {
    const data = await buildUserDetailViewData(userId, req.query.year);
    if (!data) return res.redirect("/users");

    res.render("employee/user-detail", {
      ...data,
      workplaceOfUser: req.user.workplace,
      csrfToken: req.csrfToken(),
      linkGenerated: req.query.linkGenerated === "1",
    });
  } catch (err) {
    console.log(err);
    res.redirect("/users");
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
    .select("-password -resetToken -registrationToken")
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
  const allowed = ["caslav", "kutna_hora", "hradec", "trutnov"];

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

exports.postInvalidate = async (req, res, next) => {
  const whoN = req.user.firstName;
  const whoL = req.user.lastName;
  const note = req.body.note;
  const eventId = req.body.eventId;

  try {
    const eventDoc = await Event.findOne({ _id: eventId });
    if (!eventDoc) return next();

    eventDoc.responses.push({
      firstName: whoN,
      lastName: whoL,
      note,
      date: moment().add(3600000, "ms").toDate(),
      status: 3,
    });

    await eventDoc.save();
    res.redirect("/event/" + eventId);

    await sendMail(
      process.env.RECEIVING_EMAIL,
      "Absence zrušena",
      `<p>Absence s důvodem: "${eventDoc.description}" byla zrušena.</p>
       <p>Kým: ${whoN} ${whoL}</p>
       <p>Poznámka: ${note}</p>
       <p>Pro detail klikni <a href="${process.env.BACKEND_URL}/event/${eventId}">zde</a></p>`
    );
  } catch (err) {
    console.log(err);
  }
};
