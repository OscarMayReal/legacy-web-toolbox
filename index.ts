import express from "express";
import fs from "node:fs"

const app = express();
const port = 3001;

app.set("view engine", "ejs");

app.use(express.static("public"));

app.get("/", (req, res) => {
  res.render("index");
});

app.get("/aichat", (req, res) => {
    if (!fs.existsSync("data/aichat/threads")) {
        fs.mkdirSync("data/aichat/threads", {
            recursive: true
        })
    } 
    const chatlist = fs.readdirSync("data/aichat/threads")
    res.render("aichat/index", {
        chatlist
    })
})

app.listen(port, () => {
  console.log(`Example app listening on port ${port}`);
});
