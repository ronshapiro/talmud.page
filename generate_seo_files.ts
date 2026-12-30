import * as fs from "fs";
import * as path from "path";
import {robotsTxt, Sitemap} from "./robots";

const CANONICAL_BASE_URL = "https://talmud.page";
const DIST_DIR = path.join(__dirname, "dist");

fs.mkdirSync(DIST_DIR, {recursive: true});
fs.writeFileSync(path.join(DIST_DIR, "robots.txt"), `${robotsTxt(CANONICAL_BASE_URL)}\n`);
fs.writeFileSync(path.join(DIST_DIR, "sitemap.xml"), new Sitemap(CANONICAL_BASE_URL).generate());
