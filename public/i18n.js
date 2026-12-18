export const I18N = {
  th: {
    title: 'แล็บเอเจนต์', subtitle: 'ห้องทดลองของ Claude Code แบบสด',
    head: 'หัวหน้าแล็บ', researcher: 'นักวิจัย',
    agents: 'ทีมในแล็บ', feed: 'บันทึกเหตุการณ์', session: 'เซสชัน', auto: 'อัตโนมัติ (ล่าสุด)',
    connected: 'เชื่อมต่อแล้ว', disconnected: 'หลุดการเชื่อมต่อ — กำลังต่อใหม่', mode: 'โหมด',
    modes: { hooks: 'ฮุกสด', tail: 'อ่านทรานสคริปต์', demo: 'เดโม' },
    empty: 'ยังไม่มีเหตุการณ์ — เปิด Claude Code หรือรัน npm run demo',
    tools: 'เครื่องมือ', tokens: 'โทเคน', ctx: 'บริบท', out: 'ตอบ', elapsed: 'เวลา', more: 'รอคิวอีก',
    status: { working: 'กำลังทำงาน', idle: 'พักดื่มกาแฟ', waiting: 'รออนุมัติ', done: 'เสร็จแล้ว', entering: 'กำลังเข้าแล็บ' },
    station: {
      microscope: 'ส่องกล้อง', computer: 'จดบันทึก', flask: 'ทดลองสาร', centrifuge: 'ปั่นทดสอบ', antenna: 'รับสัญญาณ',
      rocket: 'ปล่อยจรวด', robotarm: 'สั่งแขนกล', summon: 'เรียกผู้ช่วย', console: 'คิดอยู่', coffee: 'จิบกาแฟ', waiting: 'ขออนุญาต', recycle: 'เก็บกวาดบริบท',
    },
    ev: {
      session: 'เปิดแล็บ', prompt: 'ได้รับคำสั่งใหม่', agent_start: 'เข้าแล็บ', agent_stop: 'ออกจากแล็บ', stop: 'จบรอบ พักกาแฟ',
      compact: 'อัดย่อบริบท', session_end: 'ปิดแล็บ', wait: 'ยกมือรออนุมัติ', fail: 'ล้มเหลว',
    },
    lang: 'EN',
  },
  en: {
    title: 'Agent Lab', subtitle: 'Live Claude Code laboratory',
    head: 'Lab Head', researcher: 'Researcher',
    agents: 'Lab crew', feed: 'Event log', session: 'Session', auto: 'Auto (latest)',
    connected: 'Connected', disconnected: 'Disconnected — retrying', mode: 'Mode',
    modes: { hooks: 'live hooks', tail: 'transcript tail', demo: 'demo' },
    empty: 'No events yet — start Claude Code or run npm run demo',
    tools: 'Tools', tokens: 'Tokens', ctx: 'context', out: 'output', elapsed: 'Time', more: 'queued',
    status: { working: 'Working', idle: 'Coffee break', waiting: 'Needs approval', done: 'Done', entering: 'Entering' },
    station: {
      microscope: 'Inspecting', computer: 'Writing', flask: 'Experimenting', centrifuge: 'Testing', antenna: 'Fetching',
      rocket: 'Launching', robotarm: 'Robot arm', summon: 'Summoning', console: 'Thinking', coffee: 'Coffee', waiting: 'Asking', recycle: 'Compacting',
    },
    ev: {
      session: 'Lab opened', prompt: 'New instruction', agent_start: 'joined the lab', agent_stop: 'left the lab', stop: 'Turn done, coffee',
      compact: 'Compacting context', session_end: 'Lab closed', wait: 'Raised hand for approval', fail: 'failed',
    },
    lang: 'ไทย',
  },
};
