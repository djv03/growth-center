import { handler } from "@/lib/http";
import { importWorkbook } from "@/lib/importer";
export const POST = handler(async (req: Request) => {
  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) throw new Error("Invalid upload: expected an .xlsx file in field 'file'");
  if (file.size > 25 * 1024 * 1024) throw new Error("Invalid upload: file too large");
  return importWorkbook(Buffer.from(await file.arrayBuffer()), { resetApp: false, actor: "user upload" });
});
