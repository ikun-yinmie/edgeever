import { beforeEach, describe, expect, test } from "bun:test";

// Namespace discovery makes missing exports fail assertions, not named-import
// syntax. A missing source file is similarly reported by the API assertions.
const emailTemplates = await import("./email-templates.ts").catch((error) => {
  if (error.code === "ERR_MODULE_NOT_FOUND" || error.code === "MODULE_NOT_FOUND") return {};
  throw error;
});

beforeEach(() => {
  for (const name of [
    "getVerificationEmailTemplate",
    "renderEmailTextTemplate",
    "renderVerificationEmail",
    "renderFeedbackEmail",
  ]) expect(typeof emailTemplates[name]).toBe("function");
});

describe("shared email template API", () => {
  test("exports the verification and feedback renderers", () => {
    expect(typeof emailTemplates.getVerificationEmailTemplate).toBe("function");
    expect(typeof emailTemplates.renderEmailTextTemplate).toBe("function");
    expect(typeof emailTemplates.renderVerificationEmail).toBe("function");
    expect(typeof emailTemplates.renderFeedbackEmail).toBe("function");
  });
});

describe("verification email templates", () => {
  test("provides Chinese defaults for null and zh locales and English fallback", () => {
    const defaultChinese = emailTemplates.getVerificationEmailTemplate(null);
    const traditionalChinese = emailTemplates.getVerificationEmailTemplate("zh-TW", "account");
    const english = emailTemplates.getVerificationEmailTemplate("fr-FR");

    expect(defaultChinese.subject).toBe("{siteName} 注册验证码");
    expect(defaultChinese.subject).not.toContain("{code}");
    expect(defaultChinese.text).toContain("{siteName}");
    expect(defaultChinese.text).toContain("{code}");
    expect(defaultChinese.text).toContain("{expiresSeconds}");
    expect(defaultChinese.text).toContain("请勿向他人提供验证码");
    expect(traditionalChinese.subject).toContain("邮箱");
    expect(traditionalChinese.text).toContain("绑定");
    expect(traditionalChinese.text).toContain("{expiresSeconds}");
    expect(english.subject).toBe("{siteName} registration verification code");
    expect(english.text).toContain("Never share this code");
    expect(english.text).toContain("{expiresSeconds}");
  });

  test("keeps account verification language and safety notice purpose-specific", () => {
    const registration = emailTemplates.getVerificationEmailTemplate("en", "registration");
    const account = emailTemplates.getVerificationEmailTemplate("en", "account");

    expect(account.subject).not.toContain("{code}");
    expect(account.subject).toContain("account email");
    expect(account.text).toContain("verifying or binding");
    expect(account.text).toContain("Never share this code");
    expect(account.text).toContain("ignore this email");
    expect(account.text).not.toBe(registration.text);
  });

  test("replaces known tokens once while preserving repeats, unknown tokens and replacement metacharacters", () => {
    const output = emailTemplates.renderEmailTextTemplate(
      "{code}|{code}|{siteName}|{expiresMinutes}|{expiresSeconds}|{unknown}\n{code}",
      { code: "{siteName} $& <x>", siteName: "{code} & Brand", expiresMinutes: 2.5, expiresSeconds: 150 },
    );

    expect(output).toBe("{siteName} $& <x>|{siteName} $& <x>|{code} & Brand|2.5|150|{unknown}\n{siteName} $& <x>");
  });

  test("renders exact-second expiry, an independently customized subject and default body", () => {
    const email = emailTemplates.renderVerificationEmail(
      { verificationEmailSubject: "   ", verificationEmailText: null, siteName: "Notes" },
      "321654",
      "en",
      125,
    );

    expect(email.subject).toBe("Notes registration verification code");
    expect(email.subject).not.toContain("321654");
    expect(email.text).toContain("The code expires in 125 seconds.");
    expect(email.text).toContain("Never share this code.");
    expect(email.html).toContain("The code expires in 125 seconds.");
    expect(email.html).toContain("Never share this code.");
  });

  test("falls back to default text independently when only a custom subject is present", () => {
    const email = emailTemplates.renderVerificationEmail(
      { verificationEmailSubject: "Welcome {siteName}", verificationEmailText: "\n\t", siteName: "Vault" },
      "998877",
      "zh-CN",
      60,
      "account",
    );

    expect(email.subject).toBe("Welcome Vault");
    expect(email.text).toContain("正在验证或绑定 Vault 账号邮箱");
    expect(email.text).toContain("60 秒");
    expect(email.text).toContain("请勿向他人提供验证码");
  });

  test("preserves custom text replacements and line breaks while safely escaping HTML values", () => {
    const email = emailTemplates.renderVerificationEmail(
      {
        siteName: 'Brand {code} & <b>"quoted"</b>',
        verificationEmailSubject: "Custom {siteName}",
        verificationEmailText: "Start {siteName}\r\nCode: {code}\nAgain {code}; {unknown} $&",
      },
      "7< &",
      "en-US",
      95,
      "account",
      { notice: '<script>alert("x")</script> & urgent' },
    );

    expect(email.subject).toBe('Custom Brand {code} & <b>"quoted"</b>');
    expect(email.text).toBe(
      '<script>alert("x")</script> & urgent\n\nStart Brand {code} & <b>"quoted"</b>\r\nCode: 7< &\nAgain 7< &; {unknown} $&',
    );
    expect(email.html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; urgent");
    expect(email.html).toContain("Brand {code} &amp; &lt;b&gt;&quot;quoted&quot;&lt;/b&gt;");
    expect(email.html).toContain("Start Brand {code} &amp; &lt;b&gt;&quot;quoted&quot;&lt;/b&gt;\r\nCode:");
    expect(email.html).toContain("{unknown} $&amp;");
    expect(email.html).toContain(">7&lt; &amp;</span>");
    expect(email.html.match(/>7&lt; &amp;<\/span>/g)).toHaveLength(2);
    expect(email.html).not.toContain("<script>");
    expect(email.html).not.toContain("Brand <span");
  });

  test("uses a fluid table email shell and selectable code without external assets", () => {
    const email = emailTemplates.renderVerificationEmail({ siteName: "EdgeEver" }, "123456", "en", 600);

    expect(email.html).toContain('<html lang="en">');
    expect(email.html).toContain('<meta charset="UTF-8">');
    expect(email.html).toContain('<meta name="viewport"');
    expect(email.html).toContain('role="presentation"');
    expect(email.html).toContain('width="100%"');
    expect(email.html).toContain("max-width:600px");
    expect(email.html).toContain("#16A06E");
    expect(email.html).toContain("background-color:#ffffff");
    expect(email.html).toContain("user-select:all");
    expect(email.html).toContain("<span");
    expect(email.html).not.toMatch(/<(?:script|style|link)\b/i);
    expect(email.html).not.toMatch(/(?:src|href)="https?:/i);
  });
});

describe("feedback email renderer", () => {
  test("preserves the legacy text formatter, subject, reply-to and separates safe HTML sections", () => {
    const feedback = {
      sender: {
        username: 'A <User> & "friend"',
        accountId: "acct-123",
        email: "a&b@example.test",
      },
      content: "Line 1 <script>alert(1)</script>\nLine 2 & details",
      systemInfo: `Browser ${"x".repeat(250)} <unsafe> & info`,
      replyTo: "reply@example.test",
    };
    const email = emailTemplates.renderFeedbackEmail({ siteName: "My Notes" }, feedback);

    expect(email.subject).toBe("My Notes 用户反馈 / User feedback");
    expect(email.replyTo).toBe("reply@example.test");
    expect(email.text).toBe(
      'Account / 账号: A <User> & "friend"\nAccount ID / 账号 ID: acct-123\nVerified email / 已验证邮箱: a&b@example.test\n\nLine 1 <script>alert(1)</script>\nLine 2 & details\n\n--- System information / 系统信息 ---\nBrowser ' +
        `${"x".repeat(250)} <unsafe> & info`,
    );
    expect(email.html).toContain("A &lt;User&gt; &amp; &quot;friend&quot;");
    expect(email.html).toContain("a&amp;b@example.test");
    expect(email.html).toContain("Line 1 &lt;script&gt;alert(1)&lt;/script&gt;");
    expect(email.html).toContain(`Browser ${"x".repeat(250)} &lt;unsafe&gt; &amp; info`);
    expect(email.html.indexOf("Sender / 发件人")).toBeLessThan(email.html.indexOf("Feedback / 反馈"));
    expect(email.html.indexOf("Feedback / 反馈")).toBeLessThan(email.html.indexOf("System information / 系统信息"));
    expect(email.html).toContain("overflow-wrap:anywhere");
    expect(email.html).toContain("word-break:break-word");
    expect(email.html).not.toContain("<script>");
  });

  test("uses the legacy subject when no site name is configured", () => {
    const email = emailTemplates.renderFeedbackEmail({}, { content: "A note" });

    expect(email.subject).toBe("EdgeEver 用户反馈 / User feedback");
    expect(email.text).toBe("A note");
    expect(email.replyTo).toBeUndefined();
    expect(email.html).toContain("A note");
  });
});
