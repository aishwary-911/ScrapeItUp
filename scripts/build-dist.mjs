import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import JavaScriptObfuscator from "javascript-obfuscator";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const srcDir = path.join(rootDir, "static");
const outDir = path.join(rootDir, "dist");

function copyRecursiveSync(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyRecursiveSync(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function minifyCss(css) {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\s*([{}:;,>+~])\s*/g, "$1")
    .replace(/;}/g, "}")
    .replace(/\s+/g, " ")
    .trim();
}

function minifyHtml(html) {
  return html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/>\s+</g, "><")
    .trim();
}

fs.rmSync(outDir, { recursive: true, force: true });
copyRecursiveSync(srcDir, outDir);

// Maximum-difficulty CSP-safe JS obfuscation (avoids Function/eval-based debugProtection so strict CSP script-src 'self' holds)
const appJsSrc = fs.readFileSync(path.join(srcDir, "app.js"), "utf8");
const wrappedAppJs = `(function(){\n"use strict";\n${appJsSrc}\n})();`;

const obfuscated = JavaScriptObfuscator.obfuscate(wrappedAppJs, {
  compact: true,
  controlFlowFlattening: true,
  controlFlowFlatteningThreshold: 0.75,
  deadCodeInjection: true,
  deadCodeInjectionThreshold: 0.3,
  debugProtection: false, // keep strict CSP script-src 'self' without unsafe-eval
  disableConsoleOutput: true,
  identifierNamesGenerator: "hexadecimal",
  log: false,
  numbersToExpressions: true,
  renameGlobals: false,
  selfDefending: true,
  simplify: true,
  splitStrings: true,
  splitStringsChunkLength: 5,
  stringArray: true,
  stringArrayCallsTransform: true,
  stringArrayCallsTransformThreshold: 0.75,
  stringArrayEncoding: ["rc4"],
  stringArrayIndexShift: true,
  stringArrayRotate: true,
  stringArrayShuffle: true,
  stringArrayWrappersCount: 2,
  stringArrayWrappersChainedCalls: true,
  stringArrayWrappersParametersMaxCount: 4,
  stringArrayWrappersType: "function",
  stringArrayThreshold: 0.85,
  transformObjectKeys: true,
  unicodeEscapeSequence: false,
  sourceMap: false,
});

const obfCode = obfuscated.getObfuscatedCode();
fs.writeFileSync(path.join(outDir, "app.js"), obfCode, "utf8");

// Minify CSS & HTML in dist/ and strip comments
const cssPath = path.join(outDir, "styles.css");
fs.writeFileSync(cssPath, minifyCss(fs.readFileSync(cssPath, "utf8")), "utf8");

for (const htmlFile of ["index.html", "privacy.html", "terms.html", "404.html"]) {
  const p = path.join(outDir, htmlFile);
  if (fs.existsSync(p)) {
    fs.writeFileSync(p, minifyHtml(fs.readFileSync(p, "utf8")), "utf8");
  }
}

console.log(
  `Built hardened dist/ (${Buffer.byteLength(obfCode, "utf8")} bytes obfuscated app.js, 0 source maps).`
);
