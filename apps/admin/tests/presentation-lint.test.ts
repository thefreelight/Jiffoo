import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { beforeAll, describe, expect, it } from "vitest";

const adminDirectory = fileURLToPath(new URL("../", import.meta.url));
const lint = new ESLint({ cwd: adminDirectory });
const auditedPage = "app/[locale]/(themed)/products/page.tsx";

async function presentationDiagnostics(code: string, filePath = auditedPage) {
  const [result] = await lint.lintText(code, { filePath });
  expect(result.fatalErrorCount).toBe(0);
  return result.messages.filter(({ ruleId }) => ruleId?.startsWith("admin-ui/"));
}

describe("Admin presentation lint", () => {
  beforeAll(async () => {
    // Next's ESLint plugins and the TypeScript parser load on the first lint call.
    // Keep that one-time cost separate from the per-case timeout.
    await presentationDiagnostics("export default function Page() { return null; }");
  }, 30_000);

  it("flags copied theme defaults inside a composed class string", async () => {
    const diagnostics = await presentationDiagnostics(
      'const panel = "p-4 hover:rounded-[10px]"; const control = `sm:rounded-t-[7px]`; export { panel, control };',
    );

    expect(diagnostics).toEqual([
      expect.objectContaining({ ruleId: "admin-ui/prefer-radius-token", message: expect.stringContaining("rounded-lg") }),
      expect.objectContaining({ ruleId: "admin-ui/prefer-radius-token", message: expect.stringContaining("rounded-t-md") }),
    ]);
  });

  it("rejects inline page-title typography while allowing semantic and special-purpose shapes", async () => {
    const diagnostics = await presentationDiagnostics(
      'export default function Page() { return <section className="rounded-lg"><h1 style={{ fontSize: 22 }}>Products</h1><input className="rounded-md"/><span className="rounded-[calc(var(--admin-core-radius-control)*6/7)]"/><span className="rounded-[3px]"/></section>; }',
    );

    expect(diagnostics.map(({ ruleId }) => ruleId)).toEqual(["admin-ui/no-inline-page-title-typography"]);
  });

  it("gates an opted-in surface and permits an explicit exception", async () => {
    const code = 'export const shape = "rounded-[7px]";';
    const offScope = "app/[locale]/(themed)/themes/page.tsx";
    const exception = "// eslint-disable-next-line admin-ui/prefer-radius-token -- Match the imported image frame.\n" + code;

    expect(await presentationDiagnostics(code, offScope)).toEqual([]);
    expect(await presentationDiagnostics(exception)).toEqual([]);
  });
});
