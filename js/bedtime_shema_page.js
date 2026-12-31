import {driveClient} from "./google_drive/singleton.ts";
import {BedtimeShemaRenderer} from "./bedtime_shema_renderer.js";
import {onceDocumentReady} from "./once_document_ready.ts";
import {Runner} from "./page_runner.js";

const renderer = new BedtimeShemaRenderer();
window.renderer = renderer;

onceDocumentReady.execute(() => {
  const nightOfWeek = renderer.anaBechoachNightOfWeek();
  const style = document.createElement("style");
  style.type = "text/css";
  style.innerHTML = [
    `.ana-bechoach-night-${nightOfWeek} {`,
    "  background: var(--highlight-blue-50);",
    "  border-radius: 3px;",
    "}",
    `.ana-bechoach-repeat-night-${nightOfWeek} {`,
    "  display: inline;",
    "}",
  ].join("\n");
  document.head.append(style);
});

new Runner(renderer, driveClient).main();
