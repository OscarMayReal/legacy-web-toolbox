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
        for await (let message of client.fetch('1:*', { envelope: true, uid: true, internalDate: true })) {
            messages.push(message)
        }
        messages.sort((a, b) => b.internalDate.getTime() - a.internalDate.getTime());
    } finally {
        lock.release();
    }
    res.render("mail/index", {
        messages,
        foldername: "Inbox",
        folderId: "inbox"
    })
})
app.get("/mail/sent", async (req, res) => {
    const mailboxes = await client.list();
    const sentMailbox = mailboxes.find((box) => box.specialUse === '\\Sent');
    let lock = await client.getMailboxLock(sentMailbox ? sentMailbox.path : 'Sent');
    const messages = []
    try {
        for await (let message of client.fetch('1:*', { envelope: true, uid: true })) {
            messages.push(message)
        }
    } finally {
        lock.release();
    }
    res.render("mail/index", {
        messages,
        foldername: "Sent",
        folderId: "sent"
    })
})

app.get("/mail/:folder/:uid", async (req, res) => {
    if (!["inbox", "sent"].includes(req.params.folder) || !/^\d+$/.test(req.params.uid)) {
        return res.status(404).send("<h1>404 Not found</h1>");
    }

    const mailboxPath = req.params.folder === "inbox"
        ? "INBOX"
        : (await client.list()).find((box) => box.specialUse === "\\Sent")?.path ?? "Sent";
    const lock = await client.getMailboxLock(mailboxPath);
    try {
        const messages = [];
        for await (const message of client.fetch(req.params.uid, { envelope: true, bodyStructure: true }, { uid: true })) {
            messages.push(message);
        }
        if (!messages[0]) {
            return res.status(404).send("<h1>404 Not found</h1>");
        }
        const findBodyPart = (part: NonNullable<typeof messages[0]["bodyStructure"]>): { part: string; type: string } | undefined => {
            if (part.childNodes?.length) {
                const children = part.childNodes
                    .filter((child) => child.disposition?.toLowerCase() !== "attachment")
                    .map(findBodyPart)
                    .filter((child): child is { part: string; type: string } => Boolean(child));
                return children.find((child) => child.type === "text/plain")
                    ?? children.find((child) => child.type === "text/html");
            }
            const type = part.type.toLowerCase();
            if (type !== "text/html" && type !== "text/plain") return undefined;
            return { part: part.part ?? "1", type };
        };
        const bodyPart = messages[0].bodyStructure && findBodyPart(messages[0].bodyStructure);
        let body = "";
        if (bodyPart) {
            const download = await client.download(req.params.uid, bodyPart.part, { uid: true });
            if (download.content) {
                const chunks: Buffer[] = [];
                for await (const chunk of download.content) chunks.push(Buffer.from(chunk));
                body = Buffer.concat(chunks).toString("utf8");
                if (bodyPart.type === "text/html") {
                    body = body
                        .replace(/<\s*br\s*\/?\s*>/gi, "\n")
                        .replace(/<\s*\/(?:p|div|li|tr|h[1-6])\s*>/gi, "\n")
                        .replace(/<[^>]*>/g, "")
                        .replace(/&nbsp;|&#160;/gi, " ")
                        .replace(/&lt;/gi, "<")
                        .replace(/&gt;/gi, ">")
                        .replace(/&quot;/gi, '"')
                        .replace(/&#39;|&apos;/gi, "'")
                        .replace(/&amp;/gi, "&")
                        .trim();
                }
            }
        }
        return res.render("mail/emailitem", { mail: messages[0].envelope, message: messages[0], body });
    } finally {
        lock.release();
    }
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
