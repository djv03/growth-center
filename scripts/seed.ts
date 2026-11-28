import { importWorkbook } from "../src/lib/importer";
import { SOURCE_XLSX } from "../src/lib/db";
const reset = !process.argv.includes("--keep-app");
importWorkbook(SOURCE_XLSX, { resetApp: reset, actor: "seed script" }).then((s) => console.log("Imported", s.tables));
