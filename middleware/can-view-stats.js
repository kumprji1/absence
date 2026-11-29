const { isAdmin, isHead } = require("../utils/roles");

module.exports = (req, res, next) => {
  if (isAdmin(req.user) || isHead(req.user)) {
    return next();
  }
  return res.redirect("/home");
};
