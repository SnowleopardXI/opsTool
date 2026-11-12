export const initialAnnouncements = [
  { id: 1, title: "第一条公告", body: "# 维护计划\n\n**请提前保存工作。**\n\n| 时间 | 动作 |\n| --- | --- |\n| 23:00 | 更新 |\n\n- [x] 已准备\n\n[不安全链接](javascript:alert(1))\n\n<script>window.announcementInjected = true</script>", author_name: "Fixture Admin", created_at: "2026-11-12T10:00:00Z", read_at: null },
  { id: 2, title: "第二条公告", body: "> 更新完成后请重新登录。\n\n`python3 run.py`", author_name: "Fixture Admin", created_at: "2026-11-12T11:00:00Z", read_at: null },
];

export function createAnnouncementFixture({ items = initialAnnouncements, admin = false } = {}) {
  const state = { items: JSON.parse(JSON.stringify(items)), failRead: false, failList: false, requests: [] };
  function respond(url, method, payload) {
    state.requests.push({ path: url.pathname, method, payload });
    if (method === "GET" && url.pathname === "/api/announcements") {
      if (state.failList) {
        return { status: 503, body: { detail: "Fixture announcement load failed" } };
      }
      return { status: 200, body: state.items.filter((item) => url.searchParams.get("unread_only") !== "true" || !item.read_at) };
    }
    if (method === "POST" && url.pathname === "/api/announcements") {
      if (!admin) return { status: 403, body: { detail: "Administrator permission required" } };
      const value = { ...payload, id: Math.max(0, ...state.items.map((item) => item.id)) + 1,
        author_name: "Fixture Admin", created_at: new Date().toISOString(), read_at: new Date().toISOString() };
      state.items.push(value);
      return { status: 201, body: value };
    }
    const match = url.pathname.match(/^\/api\/announcements\/(\d+)\/read$/);
    if (method === "POST" && match) {
      if (state.failRead) {
        state.failRead = false;
        return { status: 503, body: { detail: "Fixture acknowledgment failed" } };
      }
      const item = state.items.find((value) => value.id === Number(match[1]));
      if (!item) return { status: 404, body: { detail: "Announcement not found" } };
      item.read_at ||= new Date().toISOString();
      return { status: 200, body: { read_at: item.read_at } };
    }
    return { status: 404, body: { detail: "Undeclared announcement fixture API" } };
  }
  return { state, respond };
}
