const User = require("../models/user");
const { validationResult } = require("express-validator");
const bcrypt = require("bcryptjs");

const PENDING_APPROVAL_MESSAGE =
  "Čeká se na povolení účtu administrátorem";

exports.getLogin = (req, res, next) => {
  if (!req.session.isLoggedIn) {
    let infoMessage;
    if (req.query.registered === "1") {
      infoMessage = PENDING_APPROVAL_MESSAGE;
    }
    return res.render("auth/login", {
      csrfToken: req.csrfToken(),
      errorMessage: undefined,
      infoMessage,
    });
  }
  res.redirect("/home");
};

exports.postLogin = (req, res, next) => {
  const email = req.body.email.trim().toLowerCase();
  const password = req.body.password;
  User.findOne({ email: email }).then(user => {
    if (!user) {
      return res.render("auth/login", {
        csrfToken: req.csrfToken(),
        errorMessage: "Email tu není registrovaný",
        infoMessage: undefined,
      });
    }
    bcrypt
      .compare(password, user.password)
      .then(match => {
        if (!match) {
          return res.render("auth/login", {
            csrfToken: req.csrfToken(),
            errorMessage: "Špatné heslo",
            infoMessage: undefined,
          });
        }
        if (user.isVerified !== 1) {
          return res.render("auth/login", {
            csrfToken: req.csrfToken(),
            errorMessage: undefined,
            infoMessage: PENDING_APPROVAL_MESSAGE,
          });
        }
        req.session.isLoggedIn = true;
        req.session.user = user;
        return req.session.save(err => {
          console.log(err);
          res.redirect("/home");
        });
      })
      .catch(err => {
        console.log(err);
      });
  });
};

exports.getRegister = (req, res, next) => {
  if (!req.session.isLoggedIn) {
    return res.render("auth/register", {
      errorMessage: undefined,
      oldInput: {
        firstName: "",
        lastName: "",
        email: "",
        password: "",
        passwordAgain: "",
        workplace: "",
      },
      csrfToken: req.csrfToken(),
    });
  }
  res.redirect("/home");
};

exports.postRegister = (req, res, next) => {
  const firstName = req.body.firstName;
  const lastName = req.body.lastName;
  const email = req.body.email;
  const password = req.body.password;
  const workplace = req.body.workplace;
  const errors = validationResult(req);

  if (!errors.isEmpty()) {
    return res.render("auth/register", {
      errorMessage: errors.array()[0].msg,
      oldInput: {
        firstName,
        lastName,
        email,
        password,
        passwordAgain: req.body.passwordAgain,
        workplace,
      },
      csrfToken: req.csrfToken(),
    });
  }

  bcrypt
    .hash(password, 12)
    .then(hashedPassword => {
      const user = new User({
        firstName,
        lastName,
        email: email.toLowerCase(),
        password: hashedPassword,
        workplace,
        isVerified: 0,
      });
      return user.save();
    })
    .then(() => res.redirect("/login?registered=1"))
    .catch(err => {
      console.log(err);
    });
};

exports.postLogout = (req, res, next) => {
  if (!req.session) {
    return next();
  }
  return req.session.destroy(err => {
    if (!err) {
      return res.redirect("/");
    }
    next(new Error(err));
    console.log(err);
  });
};

exports.getNewPassword = (req, res, next) => {
  const token = req.params.token;
  const errorMessage = req.session.passwordResetError;
  delete req.session.passwordResetError;

  User.findOne({ resetToken: token, resetTokenExpiration: { $gt: Date.now() } })
    .then(userDoc => {
      if (!userDoc) {
        return res.render("auth/newPassword", {
          userId: null,
          passwordToken: null,
          errorMessage: "Odkaz pro změnu hesla není platný nebo již vypršel.",
          linkInvalid: true,
          csrfToken: req.csrfToken(),
        });
      }
      res.render("auth/newPassword", {
        userId: userDoc._id.toString(),
        passwordToken: token,
        userEmail: userDoc.email,
        errorMessage: errorMessage || undefined,
        linkInvalid: false,
        csrfToken: req.csrfToken(),
      });
    })
    .catch(err => {
      console.log(err);
      next();
    });
};

exports.postNewPassword = (req, res, next) => {
  const token = req.params.token || req.body.passwordToken;
  const userId = req.body.userId;
  const newPassword = req.body.password;
  const errors = validationResult(req);

  if (!token) {
    return res.redirect("/login");
  }

  if (!errors.isEmpty()) {
    req.session.passwordResetError = errors.array()[0].msg;
    return res.redirect(`/reset/${token}`);
  }

  User.findOne({
    resetToken: token,
    resetTokenExpiration: { $gt: Date.now() },
    _id: userId,
  })
    .then(user => {
      if (!user) {
        req.session.passwordResetError =
          "Odkaz pro změnu hesla není platný nebo již vypršel.";
        return res.redirect(`/reset/${token}`);
      }
      return bcrypt.hash(newPassword, 12).then(hashedPass => {
        user.password = hashedPass;
        user.resetToken = undefined;
        user.resetTokenExpiration = undefined;
        return user.save().then(() => {
          res.redirect("/login");
        });
      });
    })
    .catch(err => {
      console.log(err);
      res.redirect(`/reset/${token}`);
    });
};
