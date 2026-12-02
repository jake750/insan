// The Windows update helper script (see src/app/api/update/route.web.ts).
import { join } from "node:path";

/** Single-quoted PowerShell string. */
export const q = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** What runs after this server is gone: the setup, then the new server (the old one again if the setup failed). */
export function installScript(u: { setup: string; dir: string }, app: string): string {
  return [
    `$ErrorActionPreference = 'SilentlyContinue'`,
    `Start-Sleep -Milliseconds 800`,
    `Start-Process -FilePath ${q(u.setup)} -ArgumentList '/SILENT','/SUPPRESSMSGBOXES','/NORESTART','/NOCANCEL' -Wait`,
    `& ${q(join(app, "launch.ps1"))} -ServerOnly`,
    `Remove-Item -LiteralPath ${q(u.dir)} -Recurse -Force`,
  ].join("\r\n");
}
