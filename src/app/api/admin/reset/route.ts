import { handler } from "@/lib/http";
import { SOURCE_XLSX } from "@/lib/db";
import { importWorkbook } from "@/lib/importer";
export const POST = handler(() => importWorkbook(SOURCE_XLSX, { resetApp: true, actor: "user" }));
