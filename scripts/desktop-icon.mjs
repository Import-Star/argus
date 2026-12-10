// Renders media/logo.svg to desktop/build/icon.png (1024x1024, transparent corners). electron-builder turns that one
// PNG into the .ico, .icns and the Linux icon sizes. The PNG is checked in: run this only when the logo changes.
import { readFileSync } from "node:fs";
import { chromium } from "playwright";

const svg = readFileSync("media/logo.svg", "utf8");
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1024, height: 1024 } });
  await page.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block;width:1024px;height:1024px}</style>${svg}`);
  await page.screenshot({ path: "desktop/build/icon.png", omitBackground: true, clip: { x: 0, y: 0, width: 1024, height: 1024 } });
} finally {
  await browser.close();
}
console.log("wrote desktop/build/icon.png");
