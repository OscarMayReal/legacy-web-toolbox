import { google } from "@ai-sdk/google";
import { generateText } from "ai";
import express from "express";
import ejs from "ejs";
import fs from "node:fs"
import { networkInterfaces } from "node:os";
import path from "node:path";
import "dotenv/config"
import { ImapFlow } from "imapflow";
import nodemailer from "nodemailer";
// Import the package's CommonJS entry directly. Bun's compiled ESM interop for
// the package's `import` entry exposes its named exports as the default object,
// while this CJS entry provides the wiki client (with `.search`, `.page`, etc.).
import wikipedia from "./node_modules/wikipedia/dist/index.cjs"
import basicAuth from "express-basic-auth"
import ftpsrv from "ftp-srv"

// Dynamic lookup prevents Bun's compiler from substituting configuration
// values into the executable. dotenv/config loads .env when the app starts.
const getEnv = (name: string) => process.env[name];

// When launched from a desktop file manager, open the server in a terminal so
// its logs remain visible. The child has a TTY and therefore does not relaunch.
if (process.platform === "linux" && !process.stdout.isTTY) {
    const configuredTerminal = getEnv("TERMINAL");
    const terminals: Array<{ name: string; args: string[] }> = configuredTerminal
        ? [{ name: configuredTerminal, args: ["-e"] }]
        : [
            { name: "x-terminal-emulator", args: ["-e"] },
            { name: "xterm", args: ["-e"] },
            { name: "konsole", args: ["-e"] },
            { name: "xfce4-terminal", args: ["--execute"] },
            { name: "gnome-terminal", args: ["--"] },
            { name: "kgx", args: ["--"] },
            { name: "ptyxis", args: ["--"] },
            { name: "kitty", args: ["--"] },
            { name: "alacritty", args: ["-e"] },
            { name: "foot", args: ["--"] },
            { name: "wezterm", args: ["start", "--"] }
        ];
    const terminal = terminals.find(({ name }) => Bun.which(name));
    if (!terminal) {
        console.error("No supported terminal emulator found. Install one or set TERMINAL to its command.");
        process.exit(1);
    }

    const terminalPath = Bun.which(terminal.name)!;
    const terminalProcess = Bun.spawn([
        terminalPath,
        ...terminal.args,
        process.execPath,
        ...process.argv.slice(1)
    ], {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore"
    });
    process.exit(await terminalProcess.exited);
}

const createMailClient = () => new ImapFlow({
    host: getEnv("MAIL_HOST"),
    port: parseInt(getEnv("MAIL_PORT") || "993"),
    secure: getEnv("MAIL_SECURE") == "false" ? false : true,
    auth: {
        user: getEnv("MAIL_USER"),
        pass: getEnv("MAIL_PASS")
    }
});

const transporter = nodemailer.createTransport({
  host: getEnv("SMTP_HOST"),
  port: 587,
  secure: false,
  auth: {
    user: getEnv("SMTP_USER"),
    pass: getEnv("SMTP_PASS"),
  },
});

let client = createMailClient();
let connecting: Promise<void> | undefined;

const ensureMailConnection = async () => {
    // A TCP connection can look usable after the mail server has silently
    // dropped an idle session. Check it with a cheap IMAP command before
    // letting a request use it.
    if (client.usable) {
        try {
            await client.noop();
            return;
        } catch {
            client.close();
        }
    }

    if (!connecting) {
        const nextClient = createMailClient();
        client = nextClient;
        connecting = nextClient.connect()
            .then(() => undefined)
            .catch((error) => {
                if (client === nextClient) client = createMailClient();
                throw error;
            })
            .finally(() => {
                connecting = undefined;
            });
    }

    await connecting;
};

const findArchiveMailbox = (mailboxes: Awaited<ReturnType<typeof client.list>>) =>
    mailboxes.find((box) => box.specialUse?.toLowerCase() === "\\archive")
    ?? mailboxes.find((box) => box.path.toLowerCase().split(/[/.]/).at(-1) === "archive");

const getMailFolderPath = (
    folder: string,
    mailboxes: Awaited<ReturnType<typeof client.list>>
) => {
    if (folder === "inbox") return "INBOX";
    if (folder === "sent") return mailboxes.find((box) => box.specialUse?.toLowerCase() === "\\sent")?.path ?? "Sent";
    if (folder === "archive") return findArchiveMailbox(mailboxes)?.path;
    return undefined;
};

const app = express();
const port = 3001;

const authenticationRequired = getEnv("AUTH_REQUIRED") === "true";
const users: Record<string, string> = {};
if (authenticationRequired && getEnv("AUTH_USER") && getEnv("AUTH_PASS")) {
    users[getEnv("AUTH_USER")!] = getEnv("AUTH_PASS")!;
}

if (authenticationRequired) {
    app.use(basicAuth({ users, challenge: true }));
}

app.set("view engine", "ejs");
// Views and public assets are embedded by `bun run build:exe`. Resolve them
// relative to the executable so the compiled app does not depend on its cwd.
const viewsPath = path.join(import.meta.dir, "views");
const publicPath = path.join(import.meta.dir, "public");
app.set("views", viewsPath);
app.engine("ejs", (filePath, options, callback) => {
    ejs.renderFile(filePath, options, { root: viewsPath }, callback);
});

if (!fs.existsSync("data/stathost/files")) {
    fs.mkdirSync("data/stathost/files", {
        recursive: true
    })
}

app.use("/host", express.static("data/stathost/files"))

const ftpRoot = path.resolve("data/stathost/files");
// Ports below 1024 (including FTP's default port 21) require elevated privileges.
const ftpPort = Number(getEnv("FTP_PORT") || 2121);
const getDefaultFtpPasvUrl = () => {
    try {
        return Object.values(networkInterfaces()).flat()
            .find((address) => address?.family === "IPv4" && !address.internal)?.address;
    } catch {
        // Interface enumeration can be unavailable in restricted environments.
        return undefined;
    }
};
const ftpPasvUrl = getEnv("FTP_PASV_URL")
    || getDefaultFtpPasvUrl()
    || "127.0.0.1";
const server = new ftpsrv({
    url: `ftp://${getEnv("FTP_HOST") || "0.0.0.0"}:${ftpPort}`,
    // FTP clients need a reachable address and open ports for passive transfers.
    pasv_url: ftpPasvUrl,
    pasv_min: Number(getEnv("FTP_PASV_MIN") || 50000),
    pasv_max: Number(getEnv("FTP_PASV_MAX") || 50100),
    anonymous: !authenticationRequired
});

server.on("login", ({ username, password }, resolve, reject) => {
    if (!authenticationRequired && username === "anonymous") {
        return resolve({ root: ftpRoot });
    }
    if (authenticationRequired && getEnv("AUTH_USER") && getEnv("AUTH_PASS")
        && username === getEnv("AUTH_USER") && password === getEnv("AUTH_PASS")) {
        return resolve({ root: ftpRoot });
    }
    return reject(new Error("Invalid username or password"));
});

server.listen().then(() => {
    console.log(`FTP server listening on port ${ftpPort}`);
}).catch((error) => {
    console.error("FTP server failed to start:", error);
});

app.use(async (req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();

    let assetPath: string;
    try {
        assetPath = path.resolve(publicPath, `.${decodeURIComponent(req.path)}`);
    } catch {
        return res.sendStatus(400);
    }
    if (assetPath !== publicPath && !assetPath.startsWith(`${publicPath}${path.sep}`)) return next();

    const asset = Bun.file(assetPath);
    if (!await asset.exists()) return next();

    res.type(path.extname(assetPath));
    res.setHeader("Content-Length", asset.size);
    if (req.method === "HEAD") return res.end();
    return res.end(await asset.arrayBuffer());
});

app.use("/mail", async (req, res, next) => {
    try {
        await ensureMailConnection();
        next();
    } catch (error) {
        next(error);
    }
});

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


app.get("/notes", (req, res) => {
    if (!fs.existsSync("data/notes/files")) {
        fs.mkdirSync("data/notes/files", {
            recursive: true
        })
    } 
    const notelist = fs.readdirSync("data/notes/files")
    res.render("notes/index", {
        notelist
    })
})

app.get("/notes/new", (req, res) => {
    res.render("notes/new")
})

app.get("/about", (req, res) => {
    res.render("about")
})

app.get("/wikipedia", (req, res) => {
    res.render("wikipedia/index")
})
app.get("/wikipedia/search", (req, res) => {
    res.render("wikipedia/search")
})

app.get("/mail/compose", (req, res) => {
    res.render("mail/compose", { to: "", subject: "", content: "" })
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

app.get("/mail/archive", async (req, res) => {
    const mailboxes = await client.list();
    const archiveMailbox = findArchiveMailbox(mailboxes);
    if (!archiveMailbox) {
        return res.status(404).send("<h1>Archive folder not found</h1>");
    }

    const lock = await client.getMailboxLock(archiveMailbox.path);
    const messages = [];
    try {
        for await (const message of client.fetch("1:*", { envelope: true, uid: true, internalDate: true })) {
            messages.push(message);
        }
        messages.sort((a, b) => b.internalDate.getTime() - a.internalDate.getTime());
    } finally {
        lock.release();
    }
    res.render("mail/index", {
        messages,
        foldername: "Archive",
        folderId: "archive"
    });
})

app.get("/mail/:folder/:uid", async (req, res) => {
    if (!["inbox", "sent", "archive"].includes(req.params.folder) || !/^\d+$/.test(req.params.uid)) {
        return res.status(404).send("<h1>404 Not found</h1>");
    }

    const mailboxes = req.params.folder === "inbox" ? [] : await client.list();
    const mailboxPath = req.params.folder === "inbox"
        ? "INBOX"
        : req.params.folder === "sent"
            ? mailboxes.find((box) => box.specialUse === "\\Sent")?.path ?? "Sent"
            : findArchiveMailbox(mailboxes)?.path;
    if (!mailboxPath) {
        return res.status(404).send("<h1>Archive folder not found</h1>");
    }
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
        return res.render("mail/emailitem", { mail: messages[0].envelope, message: messages[0], body, folderId: req.params.folder });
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

app.get("/notes/note/:notename/index", (req, res) => {
    if (!fs.existsSync("data/notes/files/" + req.params.notename + ".txt")) {
        return res.status(404).send("<h1>404 Not found</h1>")
    } else {
        const content = fs.readFileSync("data/notes/files/" + req.params.notename + ".txt", "utf-8")
        res.render("notes/noteindex", {
            noteName: req.params.notename,
            content
        })
    }
})

app.use(express.urlencoded({ extended: true }));

app.get("/mail/:folder/:uid/archive", async (req, res) => {
    const { folder, uid } = req.params;
    if (!["inbox", "sent", "archive"].includes(folder) || !/^\d+$/.test(uid)) {
        return res.status(404).send("<h1>404 Not found</h1>");
    }

    const mailboxes = await client.list();
    const archiveMailbox = findArchiveMailbox(mailboxes);
    if (!archiveMailbox) {
        return res.status(404).send("<h1>Archive folder not found</h1>");
    }
    if (folder === "archive") {
        return res.redirect("/mail/archive");
    }

    const sourceMailbox = folder === "inbox"
        ? "INBOX"
        : mailboxes.find((box) => box.specialUse === "\\Sent")?.path ?? "Sent";
    const lock = await client.getMailboxLock(sourceMailbox);
    try {
        await client.messageMove(uid, archiveMailbox.path, { uid: true });
    } finally {
        lock.release();
    }
    res.redirect(folder === "inbox" ? "/mail" : `/mail/${folder}`);
});

app.get("/mail/:folder/:uid/unarchive", async (req, res) => {
    const { folder, uid } = req.params;
    if (folder !== "archive" || !/^\d+$/.test(uid)) {
        return res.status(404).send("<h1>404 Not found</h1>");
    }

    const mailboxes = await client.list();
    const archiveMailbox = findArchiveMailbox(mailboxes);
    if (!archiveMailbox) {
        return res.status(404).send("<h1>Archive folder not found</h1>");
    }

    const lock = await client.getMailboxLock(archiveMailbox.path);
    try {
        await client.messageMove(uid, "INBOX", { uid: true });
    } finally {
        lock.release();
    }
    res.redirect("/mail/archive");
});

app.post("/mail/:folder/:uid/move", async (req, res) => {
    const { folder, uid } = req.params;
    const destination = req.body.destination;
    if (!["inbox", "sent", "archive"].includes(folder) || !/^\d+$/.test(uid)
        || !["inbox", "sent", "archive"].includes(destination)) {
        return res.status(400).send("<h1>Invalid move request</h1>");
    }

    const mailboxes = await client.list();
    const sourcePath = getMailFolderPath(folder, mailboxes);
    const destinationPath = getMailFolderPath(destination, mailboxes);
    if (!sourcePath || !destinationPath) {
        return res.status(404).send("<h1>Mail folder not found</h1>");
    }

    const lock = await client.getMailboxLock(sourcePath);
    try {
        await client.messageMove(uid, destinationPath, { uid: true });
    } finally {
        lock.release();
    }
    res.redirect(`/mail/${destination}`);
});

app.post("/mail/:folder/:uid/delete", async (req, res) => {
    const { folder, uid } = req.params;
    if (!["inbox", "sent", "archive"].includes(folder) || !/^\d+$/.test(uid)) {
        return res.status(404).send("<h1>404 Not found</h1>");
    }

    const mailboxes = await client.list();
    const sourcePath = getMailFolderPath(folder, mailboxes);
    if (!sourcePath) return res.status(404).send("<h1>Mail folder not found</h1>");
    const trashMailbox = mailboxes.find((box) => box.specialUse?.toLowerCase() === "\\trash")
        ?? mailboxes.find((box) => /^(trash|deleted items)$/i.test(box.path.split(/[/.]/).at(-1) ?? ""));

    const lock = await client.getMailboxLock(sourcePath);
    try {
        if (trashMailbox && trashMailbox.path !== sourcePath) {
            await client.messageMove(uid, trashMailbox.path, { uid: true });
        } else {
            await client.messageDelete(uid, { uid: true });
        }
    } finally {
        lock.release();
    }
    res.redirect(folder === "inbox" ? "/mail" : `/mail/${folder}`);
});

app.post("/mail/compose", (req, res) => {
    res.render("mail/compose", {
        to: req.body.to ?? "",
        subject: req.body.subject ?? "",
        content: req.body.content ?? ""
    });
});

app.get("/wikipedia/randompage", async (req, res) => {
    const randompage = await wikipedia.random()
    res.redirect("/wikipedia/page/" + randompage.pageid)
})

app.post("/aichat/new", (req, res) => {
    const newFile = fs.writeFileSync("data/aichat/threads/" + req.body.name.replaceAll(" ", "-") + ".json", JSON.stringify({
        messages: []
    }))
    res.redirect("/aichat/thread/" + req.body.name.replaceAll(" ", "-") + "/index")
})

app.post("/notes/new", (req, res) => {
    const newFile = fs.writeFileSync("data/notes/files/" + req.body.name.replaceAll(" ", "-") + ".txt", "")
    res.redirect("/notes/note/" + req.body.name.replaceAll(" ", "-") + "/index")
})

app.post("/notes/note/:notename/save", (req, res) => {
    const notePath = "data/notes/files/" + req.params.notename + ".txt";
    if (!fs.existsSync(notePath)) {
        return res.status(404).send("<h1>404 Not found</h1>");
    }

    fs.writeFileSync(notePath, req.body.content ?? "", "utf-8");
    return res.redirect("/notes/note/" + req.params.notename + "/index");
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

app.post("/mail/send", async (req, res) => {
    const info = await transporter.sendMail({
        from: getEnv("SMTP_USER"),
        subject: req.body.subject,
        to: [req.body.to],
        text: req.body.content
    });
    res.redirect("/mail")
})

app.get("/wikipedia/searchresults", async(req, res) => {
    const results = await wikipedia.search(req.query.searchterm)
    // console.log(results)
    res.render("wikipedia/searchresults", {
        searchterm: req.query.searchterm,
        results
    })
})

app.get("/wikipedia/page/:wikipage", async(req, res) => {
    const result = await wikipedia.page(req.params.wikipage)
    const mobileContent = await result.content()
    console.log(result)
    res.render("wikipedia/wikipage", {
        result,
        mobileContent
    })
})

app.get("/wikipedia/page/:wikipage/downloadpdf", async (req, res) => {
    try {
        const page = await wikipedia.page(req.params.wikipage)
        const pdfUrl = await wikipedia.pdf(page.title)
        const pdfResponse = await fetch(pdfUrl, {
            headers: { "User-Agent": "LegacyWebToolbox/1.0 (Wikipedia PDF download)" }
        })

        if (!pdfResponse.ok) {
            console.error(`Wikipedia PDF request failed: ${pdfResponse.status} ${pdfResponse.statusText}`)
            return res.status(502).send("Wikipedia could not generate this PDF right now.")
        }

        const filename = `${page.title.replace(/[\\/:*?"<>|\r\n]/g, "_")}.pdf`
        res.setHeader("Content-Type", "application/pdf")
        res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`)
        return res.send(Buffer.from(await pdfResponse.arrayBuffer()))
    } catch (error) {
        console.error("Wikipedia PDF download failed:", error)
        return res.status(502).send("Wikipedia could not generate this PDF right now.")
    }
})

app.listen(port, () => {
  console.log(`Example app listening on port ${port}`);
});
