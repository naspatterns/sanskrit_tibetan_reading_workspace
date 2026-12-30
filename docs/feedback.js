// 기능 제안·의견 보내기 창. [data-feedback] 요소를 누르면 열린다.
// 서버가 없는 정적 사이트라서, 쓴 내용을 (1) 메일 앱이나 (2) GitHub 이슈 작성 화면으로 넘기거나 (3) 복사하게 한다.
(function () {
  "use strict";
  const MAIL = "naspatterns@gmail.com";
  const ISSUES = "https://github.com/naspatterns/sanskrit_tibetan_reading_workspace/issues/new";
  const KINDS = ["기능 제안", "오류 신고", "사전 내용", "기타"];
  let dlg;

  function build() {
    dlg = document.createElement("dialog");
    dlg.className = "fbdlg";
    dlg.innerHTML =
      '<form method="dialog">' +
      "<h2>기능 제안 · 의견 보내기</h2>" +
      "<p>있었으면 하는 기능, 불편한 점, 틀린 내용을 알려 주세요. 짧게 써도 됩니다.</p>" +
      '<div class="kinds">' +
      KINDS.map((k, i) => '<label><input type="radio" name="kind" value="' + k + '"' + (i ? "" : " checked") + "> " + k + "</label>").join("") +
      "</div>" +
      '<textarea name="text" placeholder="예: 검색 결과에서 사전 순서를 내가 정하고 싶어요." required></textarea>' +
      '<input type="text" name="who" placeholder="이름이나 연락처 (선택 — 답을 받고 싶을 때)">' +
      '<label class="ctx"><input type="checkbox" name="ctx" checked> 지금 보고 있던 검색어와 화면 주소를 함께 보냄</label>' +
      '<div class="msg" role="status"></div>' +
      '<div class="acts">' +
      '<button type="button" class="plain" data-act="close">닫기</button>' +
      '<button type="button" data-act="copy">내용 복사</button>' +
      '<button type="button" data-act="github">GitHub에 남기기</button>' +
      '<button type="button" class="primary" data-act="mail">메일로 보내기</button>' +
      "</div></form>";
    document.body.append(dlg);
    dlg.addEventListener("click", (e) => {
      if (e.target === dlg) dlg.close();
      const act = e.target.dataset && e.target.dataset.act;
      if (act) run(act);
    });
  }

  function compose() {
    const f = dlg.querySelector("form");
    const text = f.text.value.trim();
    if (!text) { f.text.focus(); say("내용을 적어 주세요."); return null; }
    const kind = f.kind.value;
    let body = text + "\n";
    if (f.who.value.trim()) body += "\n보낸 사람: " + f.who.value.trim();
    if (f.ctx.checked) {
      const q = document.getElementById("q") || document.getElementById("text");
      const qv = q && q.value.trim();
      body += "\n\n---\n화면: " + location.href.slice(0, 300) + (qv ? "\n입력: " + qv.slice(0, 200) : "");
    }
    const title = "[" + kind + "] " + text.replace(/\s+/g, " ").slice(0, 60);
    return { title, body };
  }

  function say(s) { dlg.querySelector(".msg").textContent = s; }

  function run(act) {
    if (act === "close") return dlg.close();
    const m = compose();
    if (!m) return;
    if (act === "mail") {
      location.href = "mailto:" + MAIL + "?subject=" + encodeURIComponent(m.title) + "&body=" + encodeURIComponent(m.body);
      say("메일 앱이 열리면 '보내기'를 눌러 주세요. 열리지 않으면 '내용 복사'를 써 주세요.");
    } else if (act === "github") {
      window.open(ISSUES + "?title=" + encodeURIComponent(m.title) + "&body=" + encodeURIComponent(m.body), "_blank", "noopener");
      say("GitHub 화면에서 'Submit new issue'를 눌러야 등록됩니다 (GitHub 계정 필요).");
    } else if (act === "copy") {
      const all = m.title + "\n\n" + m.body + "\n\n받는 곳: " + MAIL;
      (navigator.clipboard ? navigator.clipboard.writeText(all) : Promise.reject()).then(
        () => say("복사했습니다. 메일이나 메신저에 붙여 넣어 " + MAIL + " 로 보내 주세요."),
        () => say("복사하지 못했습니다. 내용을 직접 선택해 복사해 주세요.")
      );
    }
  }

  document.addEventListener("click", (e) => {
    const t = e.target.closest && e.target.closest("[data-feedback]");
    if (!t) return;
    e.preventDefault();
    if (!dlg) build();
    say("");
    dlg.showModal();
    dlg.querySelector("textarea").focus();
  });
})();
