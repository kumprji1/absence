const path = require('path');
const express = require('express');
const bodyParser = require('body-parser');
const mongoose = require('mongoose');
const session = require('express-session');
const MongoDBStore = require('connect-mongodb-session')(session);
const csrf = require('csurf');
const helmet = require('helmet');
const compression = require('compression');
const moment = require('moment');
// const serverless = require('serverless-http')

require('dotenv').config();

const MONGODB_URI = `mongodb+srv://${process.env.MONGO_USER}:${process.env.MONGO_PASSWORD}@cluster0-sptrm.mongodb.net/${process.env.MONGO_DEFAULT_DATABASE}`;
 
const app = express();
const store = new MongoDBStore({
	uri: MONGODB_URI,
	collection: 'sessions',
	useUnifiedTopology: true
});

const csrfProtection = csrf();

// var dateNoow = new Date();
// dateNoow = moment(dateNoow).add(3600000, 'ms').toDate();
// console.log(dateNoow);

const errorController = require('./controllers/error');
const User = require('./models/user');
const { WORKPLACES, WORKPLACE_LABELS } = require('./utils/workplaces');
const { isAdmin, isHead } = require('./utils/roles');

const authRoutes = require('./routes/auth');
const employeeRoutes = require('./routes/employee');

app.set('view engine', 'ejs');
app.set('views', 'views');

app.use(bodyParser.urlencoded({ extended: false }));
app.use(express.static(path.join(__dirname, 'public')));
app.use(
	session({
		secret: 'my secret',
		resave: false,
		saveUninitialized: false,
		store: store,
	})
);

app.use(csrfProtection);

app.use((req, res, next) => {
	res.locals.workplaces = WORKPLACES;
	res.locals.workplaceLabels = WORKPLACE_LABELS;
	res.locals.isAdminUser = false;
	res.locals.isHeadUser = false;
	next();
});

// app.use((req, res, next) => {
//   res.locals.isAuthenticated = req.session.isLoggedIn;
//   res.locals.csrfToken = req.csrfToken();
//   next();
// });

app.use((req, res, next) => {
	if (!req.session.user) {
		return next();
	}
	User.findById(req.session.user._id)
		.then((user) => {
			req.user = user;
			res.locals.isAdminUser = isAdmin(user);
			res.locals.isHeadUser = isHead(user);
			next();
		})
		.catch((err) => console.log(err));
});

app.use(authRoutes);
app.use(employeeRoutes);
app.use(errorController.get404Page);

app.use((error, req, res, next) => {
	console.log("Heroku22")
	res.status(500).render('404');
});

app.use(helmet());
app.use(compression());
mongoose
	.connect(MONGODB_URI, { useNewUrlParser: true, useUnifiedTopology: true })
	.then((result) => {
		app.listen(process.env.PORT || 3000);
	})
	.catch((err) => {
		console.log(err);
	});

// module.exports.handler = serverless(app)
