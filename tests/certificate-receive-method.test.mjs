import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = fs.readFileSync(new URL("../gas/handleCertificateRequest.js", import.meta.url), "utf8");
const paper = "紙（窓口受取）";
const pdf = "PDF（メール送付）";

function createHarness() {
  const sent = [];
  const context = vm.createContext({
    GmailApp: {
      sendEmail(to, subject, body, options) {
        sent.push({ to, subject, body, options });
      },
    },
    Utilities: {
      formatDate(_date, _zone, format) {
        return format === "MM月dd日" ? "12月12日" : "2026年12月10日 17時00分";
      },
    },
    Session: { getScriptTimeZone: () => "Asia/Tokyo" },
  });
  vm.runInContext(source, context);
  return { context, sent };
}

for (const purpose of ["就職用", "その他"]) {
  for (const methods of [[paper], [pdf], [paper, pdf], []]) {
    test(`${purpose}: ${methods.join(" / ") || "legacy unspecified"}`, () => {
      const { context, sent } = createHarness();
      const data = context.normalizeCertificateRowData_({
        "使用目的": purpose,
        "学籍番号": "1234567",
        "名前": "テスト 学生",
        "学校名": "テスト学校",
        "コース名": "テストコース",
        "メールアドレス": "student@example.invalid",
        "担任": "テスト先生",
        "就職用_成績証明書_枚数": "1",
        "その他_在学証明書_枚数": "2",
        "備考": "一行目\n二行目",
        ...(methods.length ? { "受取方法[]": methods } : {}),
      });
      // Exercise the same notification path used by the webhook; Gmail is a local fake.
      const report = context.sendCertificateEmails_(
        data,
        { "テスト学校": "school@example.invalid" },
        { "テスト": "teacher@example.invalid" },
        "center@example.invalid",
      );
      assert.equal(report.length, 4);
      assert.ok(report.every((entry) => entry.status === "sent"));
      assert.deepEqual(sent.map((mail) => mail.to), [
        "school@example.invalid", "teacher@example.invalid", "center@example.invalid", "student@example.invalid",
      ]);
      for (const mail of sent) {
        assert.ok(mail.body.includes(`受取方法 ${methods.join(" / ") || "未指定"}\n備考\n一行目\n二行目`));
        assert.ok(mail.body.includes(purpose === "その他" ? "在学証明書 2枚" : "成績証明書 1枚"));
      }
      assert.equal(sent[0].body, sent[1].body);
      assert.equal(sent[1].body, sent[2].body);
      const studentBody = sent[3].body;
      assert.equal(studentBody.includes("申込みから２日後"), methods.includes(paper));
      assert.equal(studentBody.includes("『学生証』"), methods.includes(paper));
      assert.equal(studentBody.includes("※事務局受付時間"), methods.includes(paper));
      assert.equal(studentBody.includes("PDFは準備ができ次第、申請時のメールアドレスへ送付します。"), methods.includes(pdf));
      assert.equal(studentBody.includes("受取方法が未指定です。"), methods.length === 0);

      // Verify storage uses the same normalized value without changing existing columns.
      let headers = ["学籍番号", "受取方法", "備考"];
      let appended;
      const sheet = {
        getLastColumn: () => headers.length,
        getRange: () => ({
          getValues: () => [headers],
          setValues: (rows) => { headers = rows[0]; },
        }),
        appendRow: (values) => { appended = values; },
        getLastRow: () => 2,
      };
      assert.equal(context.appendCertificateWebhookRowToSheet_(sheet, data), 2);
      assert.equal(appended[headers.indexOf("受取方法")], methods.join("\n"));
      assert.equal(appended[headers.indexOf("学籍番号")], "1234567");
      assert.equal(appended[headers.indexOf("備考")], "一行目\n二行目");
    });
  }
}

test("receipt values accept scalar, CRLF and arrays without duplicate labels", () => {
  const { context } = createHarness();
  for (const value of [paper, `${paper}\r\n${pdf}`, [paper, pdf, paper]]) {
    const expected = value === paper ? paper : `${paper} / ${pdf}`;
    assert.ok(context.buildCertificateMailBody_({ "受取方法": value }).includes(`受取方法 ${expected}\n`));
  }
});
