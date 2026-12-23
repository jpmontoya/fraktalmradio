const express = require("express");
const path = require("path");
const hbs = require("hbs");
const cookieParser = require("cookie-parser");
const broadcast = require("./lib/music/broadcast");
const paths = require("./lib/managers/base-path");

const app = express();

app.disable('x-powered-by');

hbs.registerPartials(path.join(__dirname, "./views/partials"));
hbs.registerHelper("is", function (a, b) {
    return a === b;
});
hbs.registerHelper("startsWith", function (value, prefix) {
    return String(value || "").indexOf(String(prefix || "")) === 0;
});

const publicDirectory = path.join(__dirname, './public');
app.use(paths.middleware);
app.use(express.static(publicDirectory));
app.use('/managers/assets', express.static(path.join(publicDirectory, './managers-assets')));

//Parse URL-encoded vodies (as send by HTML forms)
app.use(express.urlencoded({extended: false}));
//Parse JSON vodies (as send by API clients)
app.use(express.json());
app.use(cookieParser());

app.set('view engine', 'hbs');

//Define Routes
app.use('/api/health', require('./routes/health'));
app.use('/music', require('./routes/music'));
app.use('/managers', require('./routes/managers'));
app.use('/', require('./routes/pages'));

broadcast.start();

app.listen(process.env.PORT || 5000, () => {
    console.log("Server started on Port 5000");
});