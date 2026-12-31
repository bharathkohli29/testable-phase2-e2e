# First-time account flow

What a brand-new customer does, as a script. Run it only when you want a **new account**; for an account that already exists, `npm test` is the right command.

```
sign up → verify the e-mail → sign in → Billing (pick the plan) → Stripe checkout (sandbox) → Execution Assistant → connect GitHub → repositories synced
```

After the last step the account behaves like any other, and the normal journey (`npm test`: Change repository / branch → repository → branch → …) carries on from there.

## Commands

| Command | What it does |
|---|---|
| `npm run test:onboarding` | Only the first-time flow. Writes `onboarding.md` / `onboarding.json` and screenshots (folder `evidence/onboarding`) into the results folder, and builds the Allure report. |
| `npm run test:first-time` | The first-time flow, and – only when it passed – the normal journey signed in as the **new** account. The saved `.env` is not changed. |
| `npm run selftest:onboarding` | Checks the flow's own logic offline (no browser, no mailbox, no site). |

## What goes where

| What | File |
|---|---|
| Order of the steps, plan, account type, waits, Stripe test values | `config/onboarding.json` |
| Buttons, fields, headings (Testable, Stripe, GitHub) | `objects/onboarding.json` |
| Texts the checks expect | `expected/onboarding.json` |
| Secrets | `.env` (encrypted on the next start, see `.env.example`) |

`.env` names for this flow: `ONBOARD_PASSWORD` (the new account's password), optional `ONBOARD_EMAIL` (otherwise the next unused address of `emails` in the config), `GRAPH_TENANT_ID`, `GRAPH_CLIENT_ID`, `GRAPH_CLIENT_SECRET`, optional `GRAPH_MAILBOX`, and optional `GITHUB_EMAIL` / `GITHUB_PASSWORD`.

## The steps

1. **Settings and sign-up details** – checks that the password and an address are there; says how the mail will be read.
2. **Sign up** – Register page; account type, organisation name (`{{stamp}}` = date and time, so each run is new), full name, address, password; Create Account. Checks `POST auth/register` and the "Check your email" screen. The address is remembered as used (`.state/onboarding.json`) and is not used again.
3. **Verify the e-mail** – with Graph set up: reads the newest mail from `no-reply@testable.cloud` with the subject "Verify your Testable account" sent to the sign-up address, takes the **Verify Email** link, opens it (only on an allowed host), checks "Email Verified!" and presses Continue. Without Graph: stops and asks a person to click the link (browser must be visible).
4. **Sign in** – with the new account.
5. **Billing** – the first sign-in opens `/billing` ("Activate Testable"); checks the page, chooses the plan, presses **Subscribe to <plan>**. If the site opens another page the account is already active and the step is SKIPPED.
6. **Stripe checkout** – only on a sandbox checkout (address contains `cs_test_`), only Stripe's published test cards. Types the Link code when the page asks for it, fills the card, presses Subscribe, waits for the Execution Assistant.
7. **Execution Assistant** – first-time page; "Can I safely deploy this commit?" → provider list → GitHub → Connect GitHub; checks the read-only permission list; Continue to GitHub.
8. **GitHub** – signs in with `GITHUB_EMAIL` / `GITHUB_PASSWORD` when both are set, presses Authorize for Testable (`github.autoAuthorize`), waits until the browser is back on Testable and "Synced N repositories from <org>" is shown.

A step that fails stops the steps after it (they show as SKIPPED with the reason).

## What still needs a person

* **GitHub two-factor / device checks** and anything unexpected on GitHub's pages: the script stops, a banner explains, and the run carries on after **Resume** in the Playwright Inspector (browser visible: `HEADLESS = N`).
* **The verification mail** until the Graph settings are in `.env`.

## Not tested against the live site

The sign-up, verification page, sign-in, Billing and Execution Assistant screens were written from what was seen on the QA site (v1.0.25). The Stripe card form, GitHub's pages, and the mail reading against the company's Microsoft tenant were **not** run – the first real run will show what needs a small adjustment (usually one line in `objects/onboarding.json`).
