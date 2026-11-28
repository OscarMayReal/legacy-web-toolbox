import { google } from "@ai-sdk/google";
import { generateText } from "ai";
import express from "express";
import fs from "node:fs"
import "dotenv/config"
import { ImapFlow } from "imapflow";

const client = new ImapFlow({
    host: process.env.MAIL_HOST,
    port: parseInt(process.env.MAIL_PORT || "993"),
    secure: process.env.MAIL_SECURE == "false" ? false : true,
    auth: {
        user: process.env.MAIL_USER,
        pass: process.env.MAIL_PASS
    }
})

await client.connect();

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

app.get("/aichat/new", (req, res) => {
    res.render("aichat/new")
})

app.get("/mail", async (req, res) => {
    let lock = await client.getMailboxLock('INBOX');
    const messages = []
    try {
        for await (let message of client.fetch('1:*', { envelope: true })) {
            messages.push(message)
        }
    } finally {
        lock.release();
    }
    res.render("mail/index", {
        messages
    })
})

app.get("/aichat/thread/:threadname/index", (req, res) => {
    if (!fs.existsSync("data/aichat/threads/" + req.params.threadname + ".json")) {
        return res.status(404).send("<h1>404 Not found</h1>")
    } else {
        const threadFile = fs.readFileSync("data/aichat/threads/" + req.params.threadname + ".json", "utf-8")
        const threadJSON = JSON.parse(threadFile)
        res.render("aichat/threadindex", {
            threadName: req.params.threadname,
            threadJSON
        })
    }
})

app.use(express.urlencoded({ extended: true }));

app.post("/aichat/new", (req, res) => {
    const newFile = fs.writeFileSync("data/aichat/threads/" + req.body.name.replaceAll(" ", "-") + ".json", JSON.stringify({
        messages: []
    }))
    res.redirect("/aichat/thread/" + req.body.name.replaceAll(" ", "-") + "/index")
})

app.post("/aichat/thread/:threadname/submit", async (req, res) => {
    if (!fs.existsSync("data/aichat/threads/" + req.params.threadname + ".json")) {
        return res.status(404).send("<h1>404 Not found</h1>")
    } else {
        const threadFile = fs.readFileSync("data/aichat/threads/" + req.params.threadname + ".json", "utf-8")
        const threadJSON = JSON.parse(threadFile)
        threadJSON.messages.push({role: "user", content: req.body.message})
        const text = await generateText({
            model: google("gemma-4-26b-a4b-it"),
            messages: threadJSON.messages
        })
        threadJSON.messages.push({role: "assistant", content: text.text})
        fs.writeFileSync("data/aichat/threads/" + req.params.threadname + ".json", JSON.stringify(threadJSON))
        return res.redirect("/aichat/thread/" + req.params.threadname  + "/index")
    }
})

app.listen(port, () => {
  console.log(`Example app listening on port ${port}`);
});
