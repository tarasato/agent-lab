# Agent Lab

ห้องทดลองพิกเซลอาร์ตแบบสด ที่แสดงว่า **Claude Code** (เอเจนต์หลัก) และ **sub-agent** ทุกตัวกำลังทำอะไรอยู่ตอนนี้
*A real-time pixel-art laboratory that shows what Claude Code and its sub-agents are doing.*

![Agent Lab demo](docs/screens/agent-lab-demo.gif)

| | |
|---|---|
| ![mail](docs/screens/desktop-th-mail-drop.png) | ![reading](docs/screens/desktop-th-mail-read.png) |
| ![team](docs/screens/desktop-th-team-working.png) | ![talking](docs/screens/desktop-th-talking.png) |
| ![coffee](docs/screens/desktop-th-coffee-sofa.png) | ![guide](docs/screens/desktop-th-guide.png) |
| ![tube](docs/screens/desktop-th-tube-send.png) | ![tube stuck](docs/screens/desktop-th-tube-stuck.png) |
| ![approval](docs/screens/desktop-th-waiting-approval.png) | ![phone](docs/screens/phone-th.png) |

ภาพทั้งหมดในโฟลเดอร์ `docs/screens/` มาจากโหมดเดโม (ข้อมูลสังเคราะห์)

## ในแล็บมีอะไร

- **หัวหน้าแล็บ** (ชายหนุ่มผมสีเงินดกฟู ใส่แว่นกันสารเคมีแบบมีสายรัด — ดันขึ้นไว้บนหัวตอนพักกาแฟ / อ่านข้อความ — เสื้อกาวน์ขาว + คลิปบอร์ด) = เอเจนต์หลัก ทำงานที่โต๊ะปฏิบัติการเคมีกลางห้อง แล้วเดินไปที่สถานีตามงานที่ทำ
- **นักวิจัย** = sub-agent แต่ละตัว เดินเข้าทางประตูไปที่โต๊ะว่าง มีป้ายชื่อเป็นคำอธิบายงาน (description) พอเสร็จก็เดินออก

| งานของ Claude Code | ในแล็บ |
|---|---|
| ข้อความใหม่จากผู้ใช้ (UserPromptSubmit · ข้อความ Telegram ผ่าน channel) | แคปซูลตกลงมาในท่อส่งเอกสาร "ติ๊ง!" มีไอคอนบอกที่มา (เครื่องบินกระดาษ = Telegram · `>` = terminal) หัวหน้าเดินมาเปิดอ่าน — ไม่แสดงเนื้อหา |
| คิด / วางแผน / เครื่องมืออื่น | โต๊ะปฏิบัติการเคมีกลางห้อง: ผสมสาร ตะเกียงบุนเซนติดไฟ |
| Read / Grep / Glob | ส่องกล้องจุลทรรศน์ |
| Edit / Write | พิมพ์คอมพิวเตอร์ (จดบันทึก) |
| Bash ทั่วไป | ขวดทดลองเดือดปุด ๆ |
| Bash ที่เป็น test / build | เครื่องปั่นเหวี่ยง: ไฟเขียวถ้าผ่าน ควันดำถ้าล้ม |
| push / deploy / publish (`git push`, `gh pr merge`, `npm publish`, `firebase deploy`, `supabase functions deploy`, `docker push` … ดูรายการเต็มในปุ่ม "คู่มือ" หรือ `ROCKET_TRIGGERS` ใน `lib/mapping.mjs`) | จรวดจิ๋วออกตัว (พุ่งขึ้น = สำเร็จ · เอียงมีควัน = ล้ม) |
| WebSearch / WebFetch | จานดาวเทียมส่งสัญญาณ |
| เครื่องมือ MCP / บริการภายนอก | ท่อส่งเอกสาร: แคปซูลพุ่งขึ้นท่อ = เรียกใช้ · ตกกลับลงมา + ไฟเขียว = ได้คำตอบ · ค้างกลางท่อ + ไฟแดง = ล้ม |
| Agent / Task (เรียก sub-agent) | ประตูเรืองแสง · นักวิจัยใหม่เดินมารับคลิปบอร์ดจากหัวหน้าก่อนไปโต๊ะ |
| SendMessage / sub-agent ส่งรายงานตอนจบ | เดินมาหากันแล้วคุยสลับบอลลูน ("ส่งงานใหม่" / "ส่งรายงาน" — ไม่แสดงเนื้อหาข้อความ) |
| รออนุมัติ (permission) | ยกมือ + บอลลูน "!" สีเหลือง |
| ว่าง / จบรอบ | ไปนั่งโซฟามุมกาแฟ จิบกาแฟ |
| อัดย่อบริบท (compaction) | กวาดของลงถังรีไซเคิล |

ปุ่ม **คู่มือ** มุมขวาบน: อธิบายทุกสัญลักษณ์พร้อมไอคอนพิกเซล (ไทย / EN) สร้างจากตารางเดียวกับที่ใช้วาดฉาก จึงตรงกับของจริงเสมอ

แผงด้านข้าง: รายชื่อทีม · เวลาที่ใช้ของแต่ละตัว · จำนวนครั้งของแต่ละเครื่องมือ · โทเคน (ถ้าอ่านได้จาก transcript) · บันทึกเหตุการณ์สด · สลับภาษาไทย / English (ค่าเริ่มต้นภาษาไทย) · เลือกเซสชันได้

### จอใหญ่กลางห้อง = status line

จอบนผนังแสดงข้อมูลชุดเดียวกับ status line ของ Claude Code เรียงลำดับและใช้ป้ายเหมือนกัน:
`โฟลเดอร์ · branch` / `model (effort)` / `ctx ▓▓░░ % (ใช้/ขนาด)` / `5h % ↻ เวลา · 7d % ↻ วัน` / `$ค่าใช้จ่าย · เวลา · +เพิ่ม/-ลบ`

- แถวล่างสุดของจอนับเอเจนต์ในเซสชัน: `Agent: 2 ทำงาน · 1 ว่าง · 3 ทั้งหมด` (หัวหน้า + sub-agent ที่ยังไม่จบ)
- ปกติ Agent Lab คำนวณเองจากสิ่งที่มี: โฟลเดอร์ · branch และ model (จาก transcript) · บริบทโดยประมาณ (`≈`) · เวลาโดยประมาณ · บรรทัดที่แก้ (นับจาก Edit/Write) — ส่วนที่รู้ได้จาก Claude Code อย่างเดียว (effort, 5h / 7d, ค่าใช้จ่าย) แสดงเป็น `—`
- อยากได้ค่าจริงครบ: ครอบคำสั่ง statusLine เดิมด้วย `scripts/statusline-tee.mjs` (ผลที่แสดงใน terminal เหมือนเดิมทุกอย่าง แค่ส่ง JSON เดียวกันมาที่ Agent Lab บนเครื่องด้วย):
  ```json
  "statusLine": { "type": "command", "command": "node /path/to/agent-lab/scripts/statusline-tee.mjs -- <คำสั่ง statusLine เดิม>" }
  ```
  เซิร์ฟเวอร์เก็บแค่ช่องที่แสดง และตัด path เหลือชื่อโฟลเดอร์สุดท้าย

## วิธีรัน

ต้องมี Node.js 18 ขึ้นไป ไม่มี dependency ให้ติดตั้ง

```bash
npm start          # รับเหตุการณ์จาก hook  → http://localhost:6767
npm run demo       # เดโม: เล่นเซสชันสังเคราะห์วนไปเรื่อย ๆ ไม่ต้องตั้ง hook
npm run tail       # อ่าน transcript ของโปรเจกต์ที่ใช้ล่าสุดแบบอ่านอย่างเดียว ไม่ต้องตั้ง hook
node server.mjs --tail <ชื่อโฟลเดอร์ใต้ ~/.claude/projects>   # เลือกโปรเจกต์เอง
node server.mjs --lan  # เปิดให้มือถือในวง LAN ดูได้ (ค่าเริ่มต้นฟังแค่ 127.0.0.1 พอร์ต 6767)
npm test           # unit test (node:test)
```

พอร์ตเริ่มต้น **6767** (เดิม 4777) · ตัวเลือก: `--port <n>` (หรือตัวแปร `AGENT_LAB_PORT`) · `--projects-root <dir>` · ใช้ `--tail` ร่วมกับโหมด hook ได้

### โหมด tail (ไม่ต้องตั้ง hook)

อ่านไฟล์ `~/.claude/projects/<project>/<session>.jsonl` และ `<session>/subagents/agent-*.jsonl` (+ `.meta.json`) **แบบอ่านอย่างเดียว** เอาเฉพาะเซสชันที่ขยับในช่วง 30 นาทีล่าสุด
ข้อจำกัด: transcript ไม่มีเหตุการณ์ "รออนุมัติ" จึงจะไม่เห็นท่ายกมือ (ต้องใช้ hook)

## ติดตั้ง hook (ให้เห็นแบบสดทุกเหตุการณ์)

```bash
node scripts/install-hooks.mjs --dry-run   # ดูก่อนว่าจะเพิ่มอะไร (ไม่แก้ไฟล์)
node scripts/install-hooks.mjs --apply     # สำรองไฟล์เป็น settings.json.bak-agent-lab-<เวลา> แล้วค่อยรวม hook เข้าไป
node scripts/install-hooks.mjs uninstall   # สำรองไฟล์ แล้วเอาเฉพาะ hook ของ Agent Lab ออก
```

- เขียนลง `~/.claude/settings.json` (user scope) แบบ **รวม** — hook / permission / ค่าเดิมทั้งหมดอยู่ครบ ไฟล์เดิมไม่ใช่ JSON ที่ถูกต้อง = ไม่แตะ
- hook ที่เพิ่ม: `PreToolUse` `PostToolUse` `PostToolUseFailure` `PermissionRequest` `Notification` `UserPromptSubmit` `Stop` `SubagentStart` `SubagentStop` `PreCompact` `SessionStart` `SessionEnd`
- ตัว hook (`hooks/agent-lab-hook.mjs`) ส่งแบบยิงแล้วลืม: timeout สั้น (0.8 วินาที, ตัดเองที่ 1.5 วินาที), ไม่พิมพ์อะไรออก stdout, ออกด้วย exit 0 เสมอ — ถ้าเซิร์ฟเวอร์ไม่ได้เปิด Claude Code ก็ทำงานต่อตามปกติ
- hook ส่งไปที่ `127.0.0.1:6767` ถ้าไม่มีใครฟังจะลอง 4777 (พอร์ตเดิม) ให้อีกครั้ง · เปลี่ยนได้ด้วย `AGENT_LAB_PORT` หรือ `AGENT_LAB_URL` (รับเฉพาะ localhost)
- ค่าใช้จ่าย: เปิด node หนึ่งครั้งต่อเหตุการณ์ (ราว 50–100 ms ต่อครั้ง)

### เปิดเซิร์ฟเวอร์อัตโนมัติตอนล็อกอิน Windows (ไม่บังคับ)

สร้าง shortcut ในโฟลเดอร์ Startup (รันใน PowerShell — แก้ path ให้ตรงกับที่ clone ไว้):

```powershell
$dir = "C:\path\to\agent-lab"
$s = (New-Object -ComObject WScript.Shell).CreateShortcut("$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Startup\Agent Lab.lnk")
$s.TargetPath = (Get-Command node).Source
$s.Arguments = "`"$dir\server.mjs`""
$s.WorkingDirectory = $dir
$s.WindowStyle = 7   # minimized
$s.Save()
```

ลบ shortcut นั้นทิ้งเมื่อไม่ต้องการแล้ว

## ความเป็นส่วนตัว

- ข้อมูลไม่ออกจากเครื่อง: เซิร์ฟเวอร์ฟังที่ `127.0.0.1` เท่านั้น (เว้นแต่ใส่ `--lan`) และไม่มีการเรียกออกอินเทอร์เน็ต
- รับ `POST /hook` จากเครื่องตัวเองเท่านั้น และปฏิเสธคำขอที่มาจากเบราว์เซอร์ (มี `Origin` หรือไม่ใช่ `application/json`) กันเว็บอื่นยิงเข้ามา
- ไม่แสดงเนื้อหาของเครื่องมือ: เหลือแค่สรุปสั้น ๆ — ชื่อไฟล์ (ไม่มี path), คำแรกของคำสั่ง (เช่น `git push`), ชื่อโดเมนของ URL, ชื่อเครื่องมือ MCP · ข้อความที่ผู้ใช้พิมพ์ (prompt) ไม่ถูกแสดง
- ทุกข้อความผ่านตัวกรองความลับ (`lib/redact.mjs`): `sk-…` `eyJ…` (JWT) `sb_…` `sbp_…` `ghp_…` `github_pat_…` `xox…` `AKIA…` `AIza…` `password=` `token=` `api_key=` `Authorization: Bearer …` รหัสใน URL `user:pass@` private key และสตริงยาวที่ดูเหมือนกุญแจ
- ตัวกรองทำงานตั้งแต่ใน hook (ข้อมูลดิบไม่ถูกส่งออกจาก process ของ hook) และกรองซ้ำที่เซิร์ฟเวอร์อีกชั้น
- โหมด tail เปิดไฟล์ transcript แบบอ่านอย่างเดียว ไม่เขียนอะไรลงโฟลเดอร์ `~/.claude`
- ระวังเวลาแคปหน้าจอแชร์: ชื่องานของ sub-agent และชื่อไฟล์อาจบอกได้ว่ากำลังทำโปรเจกต์อะไร

## โครงสร้าง

```
server.mjs                 HTTP + SSE (ไม่มี dependency), โหมด hook / tail / demo
hooks/agent-lab-hook.mjs   hook ของ Claude Code → POST สรุปเหตุการณ์ไปที่เซิร์ฟเวอร์
lib/mapping.mjs            เหตุการณ์ → สถานี/แอนิเมชัน, สรุปอินพุตของเครื่องมือ
lib/redact.mjs             ตัวกรองความลับ
lib/statusline.mjs         เนื้อหาจอใหญ่ (status line)
lib/legend.mjs             ข้อมูลปุ่มคู่มือ (สร้างจากตารางใน mapping)
scripts/statusline-tee.mjs (ไม่บังคับ) ส่ง JSON ของ status line มาที่จอใหญ่
lib/state.mjs              reducer ที่ใช้ร่วมกันทั้งเซิร์ฟเวอร์และเบราว์เซอร์
lib/transcript.mjs         อ่าน transcript JSONL (โหมด tail)
lib/demo.mjs               เซสชันสังเคราะห์สำหรับเดโม
public/                    หน้าเว็บ: canvas พิกเซลอาร์ตวาดด้วยโค้ดทั้งหมด (ไม่มีไฟล์ภาพ)
scripts/install-hooks.mjs  ติดตั้ง / ถอน hook
test/                      unit test
```

---

## English (short)

Agent Lab turns Claude Code activity into an animated pixel-art lab. The main agent is the Lab Head (a young scientist with thick silver hair, chemical safety goggles, white coat and clipboard); every sub-agent is a researcher who walks in, works at a bench and leaves when done. Tools map to stations (microscope = Read/Grep/Glob, computer = Edit/Write, flask = Bash, centrifuge = tests/builds with pass/fail light, rocket = git push/deploy, satellite dish = web, pneumatic document tube = MCP tools and incoming user messages (Telegram / terminal icon, never the text), chemistry bench = thinking, wall monitor = your status line fields + an agent count row (working / idle / total) (exact with scripts/statusline-tee.mjs, otherwise derived / "—"), raised hand = waiting for approval, coffee = idle, recycling = compaction).

- `npm start` (hooks) · `npm run demo` (synthetic session) · `npm run tail` (read-only transcripts, no hooks) · `--lan` to view from a phone · `npm test`
- Hooks: `node scripts/install-hooks.mjs --dry-run`, then `--apply` (backs up `~/.claude/settings.json` and merges; existing hooks are kept), `uninstall` to remove only Agent Lab entries. The hook is fire-and-forget, prints nothing and always exits 0.
- Privacy: localhost only by default, no network calls, tool inputs reduced to short summaries, secrets redacted in the hook and again in the server, prompts are never shown.

License: MIT
