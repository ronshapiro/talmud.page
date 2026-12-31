import {driveClient} from "./google_drive/singleton.ts";
import {MinchaShortRenderer} from "./mincha_short_renderer.js";
import {Runner} from "./page_runner.js";

const renderer = new MinchaShortRenderer();
window.renderer = renderer;

new Runner(renderer, driveClient).main();
