import * as express from "express";
import * as fs from "fs";
import * as http from "http";
import {JewishCalendar} from "kosher-zmanim";
import * as nunjucks from "nunjucks";
import {range} from "underscore";
import {parse as urlParse} from "url";
import {v4 as uuid} from "uuid";
import {
  Book,
  books,
  InvalidQueryException,
  nextAmud,
  previousAmud,
  QueryResult,
  UnknownBookNameException,
} from "./books";
import {
  ApiErrorResponse,
} from "./apiTypes";
import {
  CachedJsonResponse,
  gunzipJson,
  GZIP_CACHE_MAX_BYTES,
  gzipJson,
  sendCachedJsonResponse,
} from "./api_response_cache";
import {WeightBasedLruCache} from "./cache";
import {CorrectionPostData} from "./correctionTypes";
import {htmlEscape} from "./html_escape";
import {ConsoleLogger, Timer} from "./logger";
import {PromiseChain} from "./js/promises";
import {sendEmail} from "./mailjet";
import {RealRequestMaker} from "./request_makers";
import {robotsTxt, Sitemap} from "./robots";
import {writeJson} from "./util/json_files";
import {getWeekdayReading} from "./weekday_parshiot";
import {registerCalendarRoutes} from "./calendars";
import {formatListEnglish, formatListHebrew} from "./util/formatting";
import {isValidEmail} from "./util/email";
import {openReviewDecisionPr} from "./rsi_review_pr";
import {getTranslationProgress} from "./precomputed/translation_progress_data";

const app = express();
const debug = app.settings.env === "development";

// Server AND Client side precaching will lead to double precaching on the server. That seems
// unnecessary.
const DO_PRECACHE = false;

nunjucks.configure("dist", {
  autoescape: true,
  express: app,
});

const randomHash = (() => {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  // eslint-disable-next-line unicorn/new-for-builtins
  return [...Array(8)].map(_ => alphabet[Math.floor(Math.random() * alphabet.length)]).join("");
})();

class Logger extends ConsoleLogger {
  constructor(private readonly endpoint: string) {
    super();
  }

  error(...args: any[]) {
    super.error("ERROR", "|", this.endpoint, "|", ...args);
  }

  log(...args: any[]) {
    // eslint-disable-next-line no-console
    super.log("LOG  ", "|", this.endpoint, "|", ...args);
  }

  debug(...args: any[]) {
    // don't use console.debug, as that will get dropped by App Engine
    // eslint-disable-next-line no-console
    super.debug("DEBUG", "|", this.endpoint, "|", ...args);
  }
}

declare module "express-serve-static-core/index" {
  interface Request {
    logger: Logger;
    timer: Timer;
  }

  interface Response {
    redirectWithQueryParameters: (endpoint: string) => void;
  }
}

function createLogger(req: express.Request): Logger {
  const endpoint = (
    debug
      ? req.originalUrl
      : `${req.originalUrl} by ${req.ip}`);
  return new Logger(endpoint);
}

app.use((req, res, next) => {
  req.logger = createLogger(req);
  if (debug) {
    req.logger.debug("<incoming>");
  }
  req.timer = req.logger.newTimer();

  const superRender = res.render;
  res.render = function render(...args: Parameters<typeof superRender>) {
    // @ts-ignore
    args[1] = Object.assign(args[1] || {}, {
      debug,
      random_hash: randomHash,
    });
    superRender.call(this, ...args);// view, options, callback);
  };

  const superSendFile = res.sendFile;
  res.sendFile = function sendFile(...args: Parameters<typeof superSendFile>) {
    args[0] = `${__dirname}/${args[0]}`;
    superSendFile.call(this, ...args);
  };

  res.redirectWithQueryParameters = (endpoint: string) => {
    const search = urlParse(req.originalUrl).search ?? "";
    return res.redirect(endpoint + search);
  };

  next();
});

function sendLazyStaticFile(res: express.Response, file: string) {
  res.sendFile(file, {
    headers: {
      'Cache-Control': 'max-age=86400, stale-while-revalidate=7776000, public',
    },
  });
}

function sendRevalidatingStaticFile(res: express.Response, file: string) {
  res.sendFile(file, {
    headers: {
      'Cache-Control': 'no-cache',
    },
  });
}

app.use((req, res, next) => {
  if (req.hostname.startsWith("www.")) {
    res.redirectWithQueryParameters(req.hostname.slice(4) + req.originalUrl);
  } else {
    next();
  }
});

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.get("/stimg/:id/:filename", async (req, res) => {
  const {id, filename} = req.params;
  new RealRequestMaker()
    .makeSteinsaltzImageRequest(id, filename)
    .then(blob => {
      res.setHeader("Content-Type", blob.type);
      blob.stream().pipe(res);
    });
});

app.get("/", (req, res) => res.render("homepage.html"));
app.get("/css/:ignored/:path", (req, res) => sendLazyStaticFile(res, `css/${req.params.path}`));
app.get("/mdl/material.min.js", (req, res) => sendLazyStaticFile(res, "mdl/material.min.js"));

for (const file of fs.readdirSync("dist").filter(x => !x.endsWith(".html"))) {
  app.get(`/${file}`, (req, res) => res.sendFile(`dist/${file}`, {maxAge: 31536000}));
}

const STATIC_FILES_LAZY_CACHE_OPTIONS = {
  setHeaders: (res: express.Response) => {
    res.setHeader('Cache-Control', 'max-age=86400, stale-while-revalidate=7776000, public');
  },
};

app.use(express.static("favicon", STATIC_FILES_LAZY_CACHE_OPTIONS));
app.use("/font", express.static("fonts", STATIC_FILES_LAZY_CACHE_OPTIONS));

function segmentUrl(bookName: string, start: string, end?: string): string {
  return (end
    ? `/${bookName}/${start}/to/${end}`
    : `/${bookName}/${start}`);
}

function isNumeric(x: string) {
  return parseInt(x).toString() === x;
}

function fullDafUrl(masechet: Book, start: string, end: string): string {
  const originalStart = start;
  const originalEnd = end;

  if (isNumeric(start)) {
    start = `${start}a`;
  }
  if (isNumeric(end)) {
    end = `${end}b`;
  }
  if (!masechet.doesSectionExist(start)
    && masechet.doesSectionExist(nextAmud(start))) {
    start = nextAmud(start);
  }
  if (!masechet.doesSectionExist(end)
    && masechet.doesSectionExist(previousAmud(end))) {
    end = previousAmud(end);
  }

  if (masechet.arePagesInReverseOrder(start, end)) {
    return fullDafUrl(masechet, originalEnd, originalStart);
  }

  return segmentUrl(masechet.canonicalName, start, end);
}

app.get("/api/search/:query", (req, res) => {
  const {query} = req.params;
  let parsed: any;
  try {
    parsed = books.parseWithGuesses(query);
  } catch (e) {
    if (e instanceof InvalidQueryException) {
      return res.send({error: e.message, errorHebrew: e.messageHebrew});
    } else {
      throw e;
    }
  }

  if (parsed instanceof QueryResult) {
    return res.send({path: parsed.toUrlPathname()});
  } else if (parsed.guesses) {
    return res.send(parsed);
  }
  throw new Error(`Don't know what to do with: ${query} and ${parsed}`);
});

app.get(
  "/manifest.json",
  (req, res) => sendLazyStaticFile(res, "static/progressive_webapp_manifest.json"));

app.get(
  "/dapim-left",
  (req, res) => sendRevalidatingStaticFile(res, "static/dapim_left.html"));
app.get(
  "/dapim-left-service-worker.js",
  (req, res) => {
    res.setHeader("Service-Worker-Allowed", "/");
    sendRevalidatingStaticFile(res, "static/dapim_left_service_worker.js");
  });
app.get(
  "/scary--editor--beware",
  (req, res) => sendLazyStaticFile(res, "static/local_storage_editor.html"));


for (const [endpoint, url] of [
  [
    "/caveats/google-docs",
    "https://github.com/ronshapiro/talmud.page/blob/base/GoogleDriveCaveats.md",
  ],
  ["/notes", "https://drive.google.com/drive/search?q=talmud.page notes"],
]) {
  app.get(endpoint, (req, res) => res.redirect(url));
}

app.get("/:title/notes", (req, res) => {
  const {title} = req.params;
  const canonicalName = books.canonicalUrlName(title);
  if (canonicalName !== title) {
    return res.redirectWithQueryParameters(`/${canonicalName}/notes`);
  }
  return res.render("notes_redirecter.html", {title, bookTitle: title});
});

app.get("/browse", (req, res) => res.render("browse.html"));
app.get("/browse/*", (req, res) => res.render("browse.html"));
registerCalendarRoutes(app);
for (const alias of ["/mishna-yomi", "/mishnah-yomi", "/mishnah-yomit"]) {
  app.get(alias, (req, res) => res.redirectWithQueryParameters("/mishna-yomit"));
}
app.get("/yomi", (req, res) => res.redirectWithQueryParameters("/daf-yomi"));
app.get("/last", (req, res) => res.render("last_redirecter.html"));
app.get("/translation-progress", (request, response) => {
  const progressData = getTranslationProgress();
  return response.render("translation_progress.html", {
    translationProgressJson: JSON.stringify(progressData),
  });
});
app.get("/translation-dashboard", (request, response) => {
  return response.redirectWithQueryParameters("/translation-progress");
});
app.get("/api/translation-progress", (request, response) => {
  return response.json(getTranslationProgress());
});
app.get("/api/calendars", (request, response) => {
  return new RealRequestMaker()
    .makeRequest("/calendars")
    .then(calendarData => response.json(calendarData))
    .catch(error => {
      request.logger.error(error);
      return response.status(502).json({error: "Failed to fetch calendars from Sefaria."});
    });
});

class PagesDontExistError extends Error {
  messageHebrew: string;

  constructor(book: Book, nonExistentPages: string[]) {
    if (nonExistentPages.length === 1) {
      super(`${book.canonicalName} ${nonExistentPages[0]} doesn't exist`);
      this.messageHebrew = `${book.canonicalName} ${nonExistentPages[0]} לא קיים`;
    } else {
      super(`${book.canonicalName} ${formatListEnglish(nonExistentPages)} don't exist`);
      this.messageHebrew = `${book.canonicalName} ${formatListHebrew(nonExistentPages)} לא קיימים`;
    }

    Object.setPrototypeOf(this, PagesDontExistError.prototype);
  }
}

function validatePages(book: Book, ...pages: string[]) {
  pages = pages.map(page => page.replace(/_/g, " "));
  const nonExistentPages = pages.filter(x => !book.doesSectionExist(x));
  if (nonExistentPages.length > 0) {
    throw new PagesDontExistError(book, nonExistentPages);
  }
}

app.get("/SiddurAshkenaz", (req, res) => {
  return res.render("siddur_page.html", {title: "Siddur Ashkenaz", bookTitle: "SiddurAshkenaz"});
});

app.get("/SiddurSefard", (req, res) => {
  return res.render("siddur_page.html", {title: "Siddur Sefard", bookTitle: "SiddurSefard"});
});

app.get("/BirkatHamazon", (req, res) => {
  return res.render(
    "birkat_hamazon_page.html", {title: "Birkat Hamazon", bookTitle: "BirkatHamazon"});
});

app.get("/MinchaShort", (request, response) => {
  return response.redirectWithQueryParameters("/MinchaShortSefard");
});

app.get("/MinchaShortAshkenaz", (request, response) => {
  return response.render("mincha_short_page.html", {
    title: "Mincha Short - Ashkenaz",
    bookTitle: "MinchaShortAshkenaz",
  });
});

app.get("/MinchaShortSefard", (request, response) => {
  return response.render("mincha_short_page.html", {
    title: "Mincha Short - Sefard",
    bookTitle: "MinchaShortSefard",
  });
});

app.get("/MinchaShortEdotHaMizrach", (request, response) => {
  return response.render("mincha_short_page.html", {
    title: "Mincha Short - Edot HaMizrach",
    bookTitle: "MinchaShortEdotHaMizrach",
  });
});

app.get("/BedtimeShema", (request, response) => {
  return response.redirectWithQueryParameters("/BedtimeShemaSefard");
});

app.get("/BedtimeShemaAshkenaz", (request, response) => {
  return response.render("bedtime_shema_page.html", {
    title: "Bedtime Shema - Ashkenaz",
    bookTitle: "BedtimeShemaAshkenaz",
  });
});

app.get("/BedtimeShemaSefard", (request, response) => {
  return response.render("bedtime_shema_page.html", {
    title: "Bedtime Shema - Sefard",
    bookTitle: "BedtimeShemaSefard",
  });
});

app.get("/BedtimeShemaEdotHaMizrach", (request, response) => {
  return response.render("bedtime_shema_page.html", {
    title: "Bedtime Shema - Edot HaMizrach",
    bookTitle: "BedtimeShemaEdotHaMizrach",
  });
});

function template(book: Book): string {
  if (book.isTalmud()) {
    return "talmud_page.html";
  } else if (book.isMishna()) {
    return "mishna.html";
  } else if (book.isBibleBook()) {
    return "tanakh.html";
  } else if (book.isMishnehTorah()) {
    return "mishneh_torah.html";
  } else if (book.isShulchanArukh()) {
    return "shulchan_arukh.html";
  } else if (book.isPenineiHalacha()) {
    return "peninei_halacha.html";
  }
  throw new Error(book.canonicalName);
}

function templateArgs(book: Book): Record<string, any> {
  return {
    bookTitle: book.canonicalName,
    bookSections: btoa(JSON.stringify([...book.sections])),
  };
}

function redirectToSiddurSection(
  request: express.Request,
  response: express.Response,
  title: string,
  section: string,
) {
  const search = urlParse(request.originalUrl).search ?? "";
  return response.redirect(`/${title}${search}#amud-${section.replace(/ /g, "_")}`);
}

app.get("/:title/:section", (req, res) => {
  const {title, section} = req.params;
  const canonicalName = books.canonicalUrlName(title);
  if (canonicalName !== title) {
    return res.redirectWithQueryParameters(`/${canonicalName}/${section}`);
  }
  const book = books.byCanonicalName[title];
  if (book.isTalmud() && isNumeric(section)) {
    return res.redirectWithQueryParameters(fullDafUrl(book, section, section));
  }
  validatePages(book, section);
  if (book.bookType() === "Siddur") {
    return redirectToSiddurSection(req, res, title, section);
  }
  return res.render(template(book), {title: `${title} ${section}`, ...templateArgs(book)});
});

app.get("/:title/:start/to/:end", (req, res) => {
  const {title, start, end} = req.params;
  if (start === end) {
    return res.redirectWithQueryParameters(`/${title}/${start}`);
  }
  const canonicalName = books.canonicalUrlName(title);
  if (canonicalName !== title) {
    return res.redirectWithQueryParameters(`/${canonicalName}/${start}/to/${end}`);
  }

  const book = books.byCanonicalName[title];
  if (book.isTalmud() && (isNumeric(start) || isNumeric(end))) {
    return res.redirectWithQueryParameters(fullDafUrl(book, start, end));
  }

  validatePages(book, start, end);

  if (book.bookType() === "Siddur") {
    return redirectToSiddurSection(req, res, title, start);
  }

  if (book.arePagesInReverseOrder(start, end)) {
    return res.redirectWithQueryParameters(`/${title}/${end}/to/${start}`);
  }

  return res.render(template(book), {title: `${title} ${start} - ${end}`, ...templateArgs(book)});
});

class CacheValue<T> {
  constructor(
    readonly promise: Promise<T>,
    readonly actualValue?: T | undefined) {}
}

type CachedApiResult =
  | {readonly kind: "cached"; readonly response: CachedJsonResponse}
  | {readonly kind: "error"; readonly error: ApiErrorResponse; readonly statusCode: number};

const apiResponseCache = new WeightBasedLruCache<CacheValue<CachedApiResult>>(
  GZIP_CACHE_MAX_BYTES,
  value => (
    value.actualValue?.kind === "cached" ? value.actualValue.response.gzippedJson.length : 0
  ),
);

async function getAndCacheApiResponse(
  title: string,
  page: string,
  logger: Logger,
  verb = "Requesting",
): Promise<CachedApiResult> {
  // Load these types lazily to defer slow JSDOM import from source_formatting/html_visitor.ts
  const {ApiException, ApiRequestHandler} = await import("./api_request_handler");
  const apiRequestHandler = new ApiRequestHandler(new RealRequestMaker(), logger);

  const cacheKey = `${title} % ${page}`;
  const cached = apiResponseCache.get(cacheKey);
  if (cached) {
    logger.debug("cache hit");
    return cached.promise;
  }

  logger.log(verb);
  const originalPromise: Promise<CachedApiResult> = apiRequestHandler.handleRequest(title, page)
    .then(async response => {
      logger.log(`${verb} --- Done`);
      const gzippedJson = await gzipJson(response);
      const newValue: CachedApiResult = {
        kind: "cached",
        response: {gzippedJson, statusCode: 200},
      };
      const newPromise = Promise.resolve(newValue);
      apiResponseCache.put(cacheKey, new CacheValue(newPromise, newValue));
      return newValue;
    })
    .catch((e: Error) => {
      apiResponseCache.remove(cacheKey);
      if (e instanceof ApiException) {
        return {
          kind: "error" as const,
          error: {
            error: e.message,
            code: e.internalCode,
          },
          statusCode: e.httpStatus,
        };
      }
      const _uuid = uuid();
      logger.error(_uuid, e);
      return {
        kind: "error" as const,
        error: {
          error: "An unknown error occurred.",
          id: _uuid,
        },
        statusCode: 500,
      };
    });
  apiResponseCache.put(cacheKey, new CacheValue(originalPromise));

  return originalPromise;
}

const preCachedPageStack: [string, string, Logger][] = [];
// This ensures that at most 1 request is being precached at a time, so that hopefully they don't
// take too much precedence over actual requests
const preCachingPromiseChain = new PromiseChain();

function precache(title: string, page: string, logger: Logger) {
  if (!DO_PRECACHE) return;
  preCachedPageStack.push([title, page, logger]);
  preCachingPromiseChain.add(() => {
    return getAndCacheApiResponse(...preCachedPageStack.pop()!, "Precaching");
  });
}

app.get("/api/:title/:page", (req, res) => {
  const {title, page} = req.params;
  const canonicalName = books.canonicalUrlName(title);
  if (canonicalName !== title) {
    return res.redirectWithQueryParameters(`/api/${canonicalName}/${page}`);
  }

  const book = books.byCanonicalName[title];
  try {
    validatePages(book, page);
  } catch (e: any) {
    return res.status(404).send({error: e.message});
  }

  const promiseChain = new PromiseChain(
    getAndCacheApiResponse(title, page, req.logger)
      .then(result => {
        if (result.kind === "cached") {
          return sendCachedJsonResponse(req, res, result.response);
        }
        return res.status(result.statusCode).json(result.error);
      })
      .catch(e => {
        req.logger.error(e);
        res.status(500).json({error: "Internal Server Error"});
      })
      .finally(() => req.timer.finish("complete after")));


  for (const possiblePage of [book.nextPage(page), book.previousPage(page)]) {
    if (book.doesSectionExist(possiblePage)) {
      const logger = new Logger(`${req.originalUrl} [Precaching ${possiblePage}]`);
      promiseChain.add(() => precache(title, possiblePage, logger));
    }
  }

  return undefined;
});

app.get("/api/WeekdayTorah/:year/:month/:day/:inIsrael", (req, res) => {
  const {year, month, day, inIsrael} = req.params;
  const date = new JewishCalendar(
    parseInt(year), parseInt(month), parseInt(day), inIsrael === "true");

  Promise.all(
    range(getWeekdayReading(date)!.length).map(
      x => getAndCacheApiResponse(
        "WeekdayTorah", [year, month, day, inIsrael, x].join("/"), req.logger)),
  ).then(async results => {
    const errorCodes = results
      .filter(result => result.kind === "error")
      .map(result => (result.kind === "error" ? result.statusCode : 200));
    if (errorCodes.length > 0) {
      throw new Error(errorCodes.join(", "));
    }
    const allResponses = await Promise.all(
      results.map(result => {
        if (result.kind !== "cached") {
          throw new Error(`Unexpected response status: ${result.statusCode}`);
        }
        return gunzipJson(result.response.gzippedJson);
      }),
    );
    res.status(200).send({aliyot: allResponses});
  }).catch(e => {
    req.logger.error(e);
    res.status(500).json({error: "Internal Server Error"});
  });
});

app.get("/draw", (req, res) => res.render("draw.html"));
app.get("/draw/image/*", (req, res) => res.sendFile("draw_images/1495_300ppi.jpg"));

app.get("/robots.txt", (req, res) => {
  res.set("Cache-control", `public, max-age=${60 * 60 * 24 * 90}`);
  res.status(200).type("txt").send(robotsTxt(`https://${req.hostname}`));
});

app.get('/sitemap.xml', (req, res) => {
  res.status(200)
    .header('Content-Type', 'application/xml')
    .send(new Sitemap(`https://${req.hostname}`).generate());
});

if (fs.existsSync("mailjet_api_key")) {
  app.post("/corrections", async (req, res) => {
    if (debug) {
      // eslint-disable-next-line no-console
      console.log("Not sending correction in debug mode", req.body);
      res.status(200).send({});
      return;
    }
    const params: CorrectionPostData = req.body;
    const {
      ref,
      hebrew,
      hebrewHighlighted,
      translation,
      translationHighlighted,
      userText,
      user,
      pathname,
      isAiEdit,
    } = params;
    const {EscapeHtmlHighlightCorrections} = await import(
      "./source_formatting/escape_html_corrections");
    const maybeExcapeHighlightedSection = (text: string | undefined) => {
      return text && EscapeHtmlHighlightCorrections.process(text);
    };
    const url = `https://www.sefaria.org/${ref.replace(/ /g, "_")}`;
    const isSiddur = pathname.startsWith("/Siddur")
      || pathname.startsWith("/BirkatHamazon")
      || pathname.startsWith("/MinchaShort")
      || pathname.startsWith("/BedtimeShema");
    const {to, subject, cc} = (() => {
      if (isAiEdit) return {to: "edits@talmud.page", subject: "AI Text Correction", cc: []};
      if (isSiddur) return {to: "siddur@talmud.page", subject: "Siddur Feedback", cc: []};
      return {
        to: "corrections@sefaria.org",
        subject: "Sefaria Text Correction from talmud.page",
        cc: ["corrections@talmud.page"],
      };
    })();
    cc.push(user);
    const rtl = (text: string | undefined) => text && `<div dir="rtl">${text}</div>`;
    sendEmail({
      to,
      cc,
      subject,
      text: [
        `${ref} (${url})`,
        hebrew,
        translation,
        `Describe the error: ${userText}`,
      ].filter(x => x !== "").join("\n\n"),
      html: [
        `<a href="${htmlEscape(url)}">${htmlEscape(ref)}</a>`,
        rtl(maybeExcapeHighlightedSection(hebrewHighlighted || hebrew)),
        maybeExcapeHighlightedSection(translationHighlighted || translation),
        `<b>Describe the error:</b> ${htmlEscape(userText)}`,
      ].filter(x => x && x !== "").join("<br><br>"),
    }).then(() => res.status(200).send({}))
      .catch(e => {
        console.error(e, e?.response?.body || {});
        res.sendStatus(500);
      });
  });

  app.post("/feedback", async (req, res) => {
    if (debug) {
      req.logger.error("Not sending emails in debug mode", req.body);
      res.status(200).send({});
      return;
    }
    const userId = req.body.localStorage.userUuid ?? "<somehow missing>";
    const text: string[] = [];
    const html: string[] = [];
    const addLog = (map: any, heading: string) => {
      text.push(heading);
      html.push(`<h3>${heading}</h3><ul>`);
      for (const [key, value] of Object.entries(map)) {
        text.push(`- ${key}: ${value}`);
        html.push(`<li>${key}: <b>${value}</b></li>`);
      }
      html.push("</ul>");
    };
    if (req.body.ignored) {
      text.push("Form Ignored");
      html.push("<h1>Form Ignored</h1>");
    } else {
      addLog(req.body.form, "Feedback data");
    }
    addLog(req.body.localStorage, "localStorage");

    sendEmail({
      to: "feedback-form@talmud.page",
      subject: `Feedback Form: ${userId} ${req.body.ignored ? "IGNORED" : ""}`.trim(),
      text: text.join("\n"),
      html: html.join(""),
    }).then(() => res.status(200).send({}))
      .catch(e => {
        console.error(e, e?.response?.body || {});
        res.sendStatus(500);
      });
  });

  app.post("/event", async (req, res) => {
    if (debug) {
      req.logger.error("Not sending emails in debug mode", req.body);
      res.status(200).send({});
      return;
    }
    const userId = req.body.localStorage.userUuid ?? "<somehow missing>";
    const text: string[] = [];
    const html: string[] = ["<ul>"];
    for (const [key, value] of Object.entries(req.body)) {
      if (key === "subject") continue;
      text.push(`- ${key}: ${value}`);
      html.push(`<li>${key}: ${value}</li>`);
    }
    html.push("</ul>");

    sendEmail({
      to: "event@talmud.page",
      subject: `Event: ${userId} ${req.body.subject ?? ""}`.trim(),
      text: text.join("\n"),
      html: html.join(""),
    }).then(() => res.status(200).send({}))
      .catch(e => {
        console.error(e, e?.response?.body || {});
        res.sendStatus(500);
      });
  });
}

// Approve (optionally with edited text), or reject, a single precomputed/ai_additions/ entry
// with status: "pending" (see RsiReviewControls.tsx). Pending content is visible to every reader
// already. The RSI_REVIEW_KEY gate is temporarily disabled to expand access (PRs are reviewed
// manually before merge); callers who present a valid RSI_REVIEW_KEY are treated as recognized
// reviewers (changes are accepted directly), while unrecognized users require 3 distinct votes to
// formally approve or reject.
// Requires CREATE_ISSUE_ACCESS_TOKEN (a GitHub token with `repo` scope) in the deployment env.
app.post("/api/rsi-review-decision", async (req, res) => {
  const {
    page, ref, decision, hebrew, english, fallbackHebrew, fallbackEnglish,
    reason, key, knownPrNumber, reviewerIdentity, username,
  } = req.body ?? {};
  const recognizedReviewer = typeof key === "string"
    && key.length > 0
    && key === process.env.RSI_REVIEW_KEY;

  if (typeof page !== "string" || typeof ref !== "string"
      || (decision !== "approve" && decision !== "reject")) {
    res.sendStatus(400);
    return;
  }

  const rawReviewerEmail = typeof reviewerIdentity === "string"
    ? reviewerIdentity
    : (typeof username === "string" ? username : "");
  const reviewerEmail = rawReviewerEmail.trim();
  if (!isValidEmail(reviewerEmail)) {
    res.status(400).send({error: "A valid email address is required."});
    return;
  }

  const token = process.env.CREATE_ISSUE_ACCESS_TOKEN;
  if (!token) {
    req.logger.error(
      "CREATE_ISSUE_ACCESS_TOKEN is not configured; dropping RSI review decision", ref);
    res.sendStatus(503);
    return;
  }

  if (debug) {
    req.logger.log("Not opening a review-decision PR in debug mode", {page, ref, decision});
    res.status(200).send({url: undefined, prNumber: undefined});
    return;
  }

  try {
    const result = await openReviewDecisionPr(
      {
        page,
        ref,
        decision,
        hebrew,
        english,
        fallbackHebrew,
        fallbackEnglish,
        reason,
        knownPrNumber,
        reviewerIdentity: reviewerEmail,
        username: reviewerEmail,
        recognizedReviewer,
      },
      token,
    );
    res.status(200).send(result);
  } catch (e) {
    req.logger.error(e);
    res.sendStatus(500);
  }
});

if (debug) {
  app.post("/google-docs-record", (req, res) => {
    const dataDump = req.body;
    dataDump.revisionId = "revisionId";
    delete dataDump.documentStyle;
    delete dataDump.namedStyles;
    delete dataDump.suggestionsViewMode;
    writeJson("js/google_drive/__tests__/do_not_submit_rename_me.json", dataDump);
    res.send("");
  });
}

app.use((err: Error, req: express.Request, res: express.Response, next: express.NextFunction) => {
  const send404 = (message: string, messageHebrew: string, title: string, titleHebrew: string) => {
    return res.status(404).render("error_page.html", {message, messageHebrew, title, titleHebrew});
  };

  if (err instanceof PagesDontExistError) {
    return send404(err.message, err.messageHebrew, "Error", "שגיאה");
  } else if (err instanceof InvalidQueryException) {
    return send404(err.message, err.messageHebrew, "Invalid Query", "חיפוש לא תקין");
  } else if (err instanceof UnknownBookNameException) {
    return send404(
      `Could not find title ${err.message}`,
      `לא נמצא ${err.message}`,
      "Invalid Query", "חיפוש לא תקין");
  }

  return next(err);
});

// This should be last so that no it doesn't interrupt other middleware
app.use((req, res) => {
  return res.status(404).render("error_page.html", {
    message: "We don't know what happened!",
    messageHebrew: "לא יודעים מה קרה!",
    title: "Unknown Error",
    titleHebrew: "שגיאה לא מוכרת",
  });
});

export function expressMain(port: number): http.Server {
  return app.listen(port, () => {
    // eslint-disable-next-line no-console
    console.log(`Express listening on ${port}`);
  });
}
