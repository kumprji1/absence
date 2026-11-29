const { WORKPLACE_IDS } = require("./workplaces");

const isAdmin = user => !!(user && user.workplace === "vse");

const isHead = user =>
  !!(
    user &&
    !isAdmin(user) &&
    user.role === "head" &&
    WORKPLACE_IDS.includes(user.workplace)
  );

const canViewWorkplace = (user, workplaceId) =>
  isAdmin(user) || (isHead(user) && user.workplace === workplaceId);

const isWorkAbsence = event => !!(event && event.isWorkAbsence === true);

module.exports = {
  isAdmin,
  isHead,
  canViewWorkplace,
  isWorkAbsence,
};
