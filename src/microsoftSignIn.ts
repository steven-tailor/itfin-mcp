import { type Action, driveSignIn, type Point } from "./googleSignIn.js";

/** What a page shows that matters for sign-in. Positions are viewport coordinates. */
export interface MicrosoftProbe {
  microsoftButton?: Point;
  accountChoice?: Point;
  /** "Yes" on the "Stay signed in?" page. */
  staySignedIn?: Point;
  hasPasswordInput: boolean;
  /** A filled field holds a refused login or what the person is typing, so it is left alone. */
  hasEmptyEmailInput: boolean;
}

const MICROSOFT_HOST = "login.microsoftonline.com";
const EMAIL_INPUT = 'input[name="loginfmt"]';
const SUBMIT_BUTTON = "#idSIButton9";

/** Picks the next step for one page. Passwords, passkeys and 2-step verification are left to the person. */
export function decideMicrosoft(pageUrl: string, probe: MicrosoftProbe, email: string, workspaceUrl: string, microsoftWindowOpen: boolean): Action | undefined {
  const url = new URL(pageUrl);
  if (url.origin === new URL(workspaceUrl).origin) {
    if (!url.pathname.startsWith("/auth/login") || microsoftWindowOpen || !probe.microsoftButton) return undefined;
    return { step: "microsoft-button", click: probe.microsoftButton };
  }
  if (url.protocol !== "https:" || url.hostname !== MICROSOFT_HOST || probe.hasPasswordInput) return undefined;
  if (probe.accountChoice) return { step: "account", click: probe.accountChoice };
  if (probe.hasEmptyEmailInput) return { step: "email", type: { selector: EMAIL_INPUT, text: email, submitButton: SUBMIT_BUTTON } };
  if (probe.staySignedIn) return { step: "stay-signed-in", click: probe.staySignedIn };
  return undefined;
}

/** Runs inside the page: finds the visible elements `decideMicrosoft` needs. */
function probeExpression(email: string): string {
  return `(() => {
    const centre = (el) => { const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; };
    const visible = (sel) => [...document.querySelectorAll(sel)].find((e) => e.getBoundingClientRect().width > 0);
    const want = ${JSON.stringify(email.toLowerCase())};
    const button = visible('button.itf-button__microsoft:not(:disabled)');
    const account = [...document.querySelectorAll('[role="button"][data-test-id]')]
      .find((e) => e.dataset.testId.toLowerCase() === want && e.getBoundingClientRect().width > 0);
    const yes = document.querySelector('#KmsiCheckboxField') && visible(${JSON.stringify(SUBMIT_BUTTON)});
    return {
      microsoftButton: button ? centre(button) : undefined,
      accountChoice: account ? centre(account) : undefined,
      staySignedIn: yes ? centre(yes) : undefined,
      // The email page has a password field too, moved off screen.
      hasPasswordInput: !!visible('input[name="passwd"]:not(.moveOffScreen)'),
      hasEmptyEmailInput: visible(${JSON.stringify(EMAIL_INPUT)})?.value === '',
    };
  })()`;
}

/** Signs in to Microsoft for the login browser on `port`, until `signal` aborts. */
export function driveMicrosoftSignIn(opts: { port: number; workspaceUrl: string; email: string; signal: AbortSignal }): Promise<void> {
  return driveSignIn<MicrosoftProbe>({
    port: opts.port,
    signal: opts.signal,
    host: MICROSOFT_HOST,
    probeExpression: probeExpression(opts.email),
    decide: (pageUrl, probe, windowOpen) => decideMicrosoft(pageUrl, probe, opts.email, opts.workspaceUrl, windowOpen),
  });
}
