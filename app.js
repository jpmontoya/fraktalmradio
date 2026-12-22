const express = require("express");
const path = require("path");
const hbs = require("hbs");
const broadcast = require("./lib/music/broadcast");

const app = express();

hbs.registerPartials(path.join(__dirname, "./views/partials"));
hbs.registerHelper("is", function (a, b) {
    return a === b;
});

const publicDirectory = path.join(__dirname, './public');
app.use(express.static(publicDirectory));

//Parse URL-encoded vodies (as send by HTML forms)
app.use(express.urlencoded({extended: false}));
//Parse JSON vodies (as send by API clients)
app.use(express.json());

app.set('view engine', 'hbs');

//Define Routes
app.use('/music', require('./routes/music'));
app.use('/', require('./routes/pages'));

broadcast.start();

app.listen(process.env.PORT || 5000, () => {
    console.log("Server started on Port 5000");
});