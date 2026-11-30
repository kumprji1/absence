const moment = require("moment");

const WORK_START_HOUR = 8;
const WORK_END_HOUR = 16;
const HOURS_PER_WORKDAY = WORK_END_HOUR - WORK_START_HOUR;

const ATTENDANCE_RATINGS = [
  {
    level: 1,
    title: "Maximálně spolehlivý přístup",
    shortLabel: "Výborná docházka",
    icon: "shield-check",
    colorClass: "rating-1",
    rangeLabel: "do 80 h",
    bullets: [
      "Docházka je výborná a spolehlivá.",
      "Absence jsou minimální a vždy včas komunikované.",
      "V případě potřeby pomáháš zajistit zastupování nebo podporu týmu.",
      "Svým přístupem podporuješ stabilitu školy i kolegů.",
    ],
  },
  {
    level: 2,
    title: "Velmi dobrý přístup",
    shortLabel: "Velmi dobrá docházka",
    icon: "thumb-up",
    colorClass: "rating-2",
    rangeLabel: "do 120 h",
    bullets: [
      "Docházka je velmi dobrá.",
      "Občasné absence nenarušují chod školy.",
      "Komunikace při nepřítomnosti je spolehlivá.",
      "Aktivně se snažíš minimalizovat dopady na tým.",
    ],
  },
  {
    level: 3,
    title: "Přiměřeně spolehlivý přístup",
    shortLabel: "Standardní docházka",
    icon: "balance",
    colorClass: "rating-3",
    rangeLabel: "do 200 h",
    bullets: [
      "Docházka odpovídá běžnému standardu.",
      "Absence jsou většinou omluvené a zvládnuté.",
      "Včasná domluva pomáhá vše hladce pokrýt.",
      "Tým situaci zvládá a zastoupení se daří zajistit.",
    ],
  },
  {
    level: 4,
    title: "Docházka s rezervou",
    shortLabel: "S rezervou",
    icon: "warning",
    colorClass: "rating-4",
    rangeLabel: "do 250 h",
    bullets: [
      "Absence jsou častější, situace je ale zvládnutelná.",
      "Včasná domluva pomáhá týmu se v klidu připravit.",
      "Zastupování se daří zajistit, když je o něm včas vědět.",
      "Malý posun v plánování může kolegům hodně ulehčit.",
    ],
  },
  {
    level: 5,
    title: "Vyšší míra absencí",
    shortLabel: "Vyšší absence",
    icon: "alert",
    colorClass: "rating-5",
    rangeLabel: "nad 250 h",
    bullets: [
      "Absence jsou vyšší a stojí za společnou domluvu.",
      "Čím dříve se nepřítomnost oznámí, tím snáz se naplánuje zastoupení.",
      "Tým ocení, když se dopady na kolegy daří co nejvíc zmírnit.",
      "Společně lze najít způsob, jak docházku postupně vylepšit.",
    ],
  },
];

const isWeekday = date => {
  const day = date.getDay();
  return day >= 1 && day <= 5;
};

const getYearRange = (year) => {
  const yearStart = new Date(year, 0, 1);
  const yearEnd = new Date(year, 11, 31, 23, 59, 59, 999);
  const now = moment().add(3600000, "ms").toDate();
  const rangeEnd = year === now.getFullYear() && now < yearEnd ? now : yearEnd;
  return { yearStart, yearEnd: rangeEnd };
};

const countPotentialWorkHours = (rangeStart, rangeEnd) => {
  let hours = 0;
  let current = new Date(
    rangeStart.getFullYear(),
    rangeStart.getMonth(),
    rangeStart.getDate()
  );
  const endDay = new Date(
    rangeEnd.getFullYear(),
    rangeEnd.getMonth(),
    rangeEnd.getDate()
  );

  while (current <= endDay) {
    if (isWeekday(current)) hours += HOURS_PER_WORKDAY;
    current = moment(current).add(1, "day").toDate();
  }
  return hours;
};

const getWorkHoursAbsentForDay = (fromDate, toDate, dayDate) => {
  const y = dayDate.getFullYear();
  const m = dayDate.getMonth();
  const d = dayDate.getDate();
  const workStart = new Date(y, m, d, WORK_START_HOUR, 0, 0, 0);
  const workEnd = new Date(y, m, d, WORK_END_HOUR, 0, 0, 0);
  const dayEnd = new Date(y, m, d, 23, 59, 59, 999);

  if (toDate < workStart || fromDate > dayEnd) return 0;

  const overlapStart = Math.max(fromDate.getTime(), workStart.getTime());
  const overlapEnd = Math.min(toDate.getTime(), workEnd.getTime());
  if (overlapEnd <= overlapStart) return 0;

  return (overlapEnd - overlapStart) / (1000 * 60 * 60);
};

const getTotalHoursAbsentForDay = (fromDate, toDate, dayDate) => {
  const y = dayDate.getFullYear();
  const m = dayDate.getMonth();
  const d = dayDate.getDate();
  const dayStart = new Date(y, m, d, 0, 0, 0, 0);
  const dayEnd = new Date(y, m, d, 23, 59, 59, 999);

  if (toDate < dayStart || fromDate > dayEnd) return 0;

  const overlapStart = Math.max(fromDate.getTime(), dayStart.getTime());
  const overlapEnd = Math.min(toDate.getTime(), dayEnd.getTime());
  if (overlapEnd <= overlapStart) return 0;

  return (overlapEnd - overlapStart) / (1000 * 60 * 60);
};

const sumHoursInRange = (fromDate, toDate, yearStart, yearEnd, dayCalculator) => {
  const start = fromDate < yearStart ? yearStart : fromDate;
  const end = toDate > yearEnd ? yearEnd : toDate;
  if (start > end) return 0;

  let total = 0;
  let current = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  const endDay = new Date(end.getFullYear(), end.getMonth(), end.getDate());

  while (current <= endDay) {
    total += dayCalculator(start, end, current);
    current = moment(current).add(1, "day").toDate();
  }
  return total;
};

const getRatingLevel = workHours => {
  if (workHours <= 80) return 1;
  if (workHours <= 120) return 2;
  if (workHours <= 200) return 3;
  if (workHours <= 250) return 4;
  return 5;
};

const formatHours = hours => {
  const rounded = Math.round(hours * 10) / 10;
  return rounded.toString().replace(".", ",") + " h";
};

const countAbsenceForEvent = (event, yearStart, yearEnd) => {
  const workHours = sumHoursInRange(
    event.fromDate,
    event.toDate,
    yearStart,
    yearEnd,
    (from, to, day) => {
      if (!isWeekday(day)) return 0;
      return getWorkHoursAbsentForDay(from, to, day);
    }
  );
  const totalHours = sumHoursInRange(
    event.fromDate,
    event.toDate,
    yearStart,
    yearEnd,
    getTotalHoursAbsentForDay
  );
  return { workHours, totalHours };
};

exports.ATTENDANCE_RATINGS = ATTENDANCE_RATINGS;
exports.HOURS_PER_WORKDAY = HOURS_PER_WORKDAY;

exports.getRatingByLevel = level =>
  ATTENDANCE_RATINGS.find(r => r.level === level) || ATTENDANCE_RATINGS[2];

exports.buildUserAttendanceStats = (user, events, year, options = {}) => {
  const includeWorkAbsences = options.includeWorkAbsences === true;
  const { yearStart, yearEnd } = getYearRange(year);
  const potentialWorkHours = countPotentialWorkHours(yearStart, yearEnd);

  let countedWorkHours = 0;
  let personalWorkHours = 0;
  let workAbsenceHours = 0;
  let totalHoursAbsent = 0;
  let absenceCount = 0;

  events.forEach(event => {
    if (event.fromDate > yearEnd || event.toDate < yearStart) return;
    const { workHours, totalHours } = countAbsenceForEvent(
      event,
      yearStart,
      yearEnd
    );
    const duty = event.isWorkAbsence === true;
    if (duty) workAbsenceHours += workHours;
    else personalWorkHours += workHours;

    if (includeWorkAbsences || !duty) {
      countedWorkHours += workHours;
      totalHoursAbsent += totalHours;
      absenceCount++;
    }
  });

  const absenceRate =
    potentialWorkHours > 0
      ? (countedWorkHours / potentialWorkHours) * 100
      : 0;
  const ratingLevel = getRatingLevel(countedWorkHours);
  const rating = exports.getRatingByLevel(ratingLevel);
  const round = hours => Math.round(hours * 10) / 10;

  return {
    userId: user._id.toString(),
    firstName: user.firstName,
    lastName: user.lastName,
    email: user.email,
    workplace: user.workplace,
    workHoursAbsent: round(countedWorkHours),
    personalWorkHours: round(personalWorkHours),
    workAbsenceHours: round(workAbsenceHours),
    totalHoursAbsent: round(totalHoursAbsent),
    absenceCount,
    potentialWorkHours,
    absenceRate: Math.round(absenceRate * 10) / 10,
    workHoursFormatted: formatHours(countedWorkHours),
    personalHoursFormatted: formatHours(personalWorkHours),
    workAbsenceHoursFormatted: formatHours(workAbsenceHours),
    totalHoursFormatted: formatHours(totalHoursAbsent),
    potentialHoursFormatted: formatHours(potentialWorkHours),
    ratingLevel,
    rating,
  };
};

exports.getAvailableYears = () => {
  const currentYear = new Date().getFullYear();
  return [currentYear, currentYear - 1, currentYear - 2];
};
