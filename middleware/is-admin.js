module.exports = (req, res, next) => {
    if (req.user && req.user.workplace === 'vse') {
        return next();
    }
    return res.redirect('/home');
};
