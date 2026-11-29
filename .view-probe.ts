import ejs from "ejs";
import path from "node:path";
const root = path.join(import.meta.dir, "views");
const output = await ejs.renderFile(path.join(root, "wikipedia/index.ejs"), {}, { root });
console.log(output.includes("Search Wikipedia"), output.includes("/styles.css"), output.length);
