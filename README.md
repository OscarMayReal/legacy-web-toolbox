# legacy-web-toolbox

Legacy web toolbox is a server-side rendered web app that allows you to use some services on old computers.

## Running:
just download and run the executable. you might nee to make it executable using chmod, or the properties panel from some file managers (such as nautilus). you need to set up the env variables

## Features:

### Email
Legacy Web Toolbox can let you view your emails.

to use this feature, you need to set these vars in your env file

```
MAIL_HOST=
MAIL_USER=
MAIL_PASS=

SMTP_HOST=
SMTP_USER=
SMTP_PASS=
```

Your email provider must support smtp and imap for this to work, and you usually need an app specific password. The only provider i tested that worked is iCloud Mail, i had issues with Gmail, and Outlook.com is unsupported (they block password based imap auth)

### AI Chat
You can use AI chat to talk to AI from Legacy Web Toolbox. It uses the ```gemma-4-26b-a4b-it``` from Google AI Studio. you can get an API key for free from Google AI Studio, and set it in your env file
```AUTH_REQUIRED="true"
GOOGLE_GENERATIVE_AI_API_KEY=
```

### Wikipedia
you can search for wikipedia pages, read them, or even download them as a PDF. This feature does not require any env variables to be set

### Notes
You can create and edit notes from Legacy Web Toolbox. they get stored as txt files in the data folder under the notes/files directory. This feature does not require any env files to be set

### Web Hosting
You can host websites using Legacy Web Tools. it is designed for simple hosting, not public hosting. The ftp server runs on 2121

### Auth
you can require authentication for the web server and the ftp server using the env  variables
```
AUTH_REQUIRED="true"
AUTH_USER=
AUTH_pass=
```

## Running from source

```bash
bun install
```

then run

```bash
bun index.ts
```

## Build a standalone executable

Build a single-file executable for the current platform:

```bash
bun run build:exe
```

The executable is written to `dist/legacy-web-toolbox`. Views and public assets
are embedded in it. Configuration is read when the executable starts, either
from environment variables or from a `.env` file in the current working
directory. On Linux, launching it without an existing terminal opens it in
`x-terminal-emulator` (or the terminal named by `TERMINAL`) so server logs stay
visible. For example:

```bash
MAIL_HOST=imap.example.com MAIL_USER=you@example.com MAIL_PASS=secret ./dist/legacy-web-toolbox
```

Keep `.env` beside your runtime working directory (or export the variables in
your service configuration); it is not included in the executable.
