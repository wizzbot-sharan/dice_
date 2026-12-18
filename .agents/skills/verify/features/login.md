# Login & session

Dashboard login authenticates an operator against `POST /api/auth/login`, stores the session token, transitions to the `Dice Automation` workspace, and clears the session on `Logout`.

## Sub-features

- `login-invalid` rejects bad credentials with an inline error banner.
- `login-valid` signs in with valid credentials and loads the `Clients` workspace.
- `login-logout` clears the session and returns to `Dice Login`.

## How to get to it (user POV)

- Open `http://127.0.0.1:3199` in a browser when unauthenticated.
- Click `Logout` in the top-right header when authenticated.

## Driving it with Playwright MCP

Preconditions:

- `verify-server.js` is running on `http://127.0.0.1:3199` and Doctor passes.
- Browser has no active session (fresh context or logged out).

- **Open login screen.** Call `browser_navigate` to `http://127.0.0.1:3199` and `browser_snapshot`. Heading `Dice Login`, `Username` input (`placeholder="admin"`), `Password` input (`placeholder="••••••••••••"`), and `Sign In` button are visible.
- **Reject invalid credentials.** Fill `Username` with `admin` and `Password` with `wrong-pass`, then click `Sign In`. An error banner (`Invalid username or password`) appears and the login form remains visible.
- **Sign in with valid credentials.** Fill `Username` with `admin` and `Password` with `applywizz2026`, then click `Sign In`. The `Dice Automation` header, `Workspace Sections` nav (`Clients`, `Failed Apps`, `Live Logs`, `Graphs`), and seeded client `AWL_1001` appear.
- **Proof.** Capture `browser_snapshot` and `browser_take_screenshot` to `/tmp/dice-verify-$RUN_ID/artifacts/login/authenticated.png`.
- **Sign out.** Click `Logout` in the header. The `Dice Login` heading returns.

## Gotchas

- `DASHBOARD_USERNAME` and `DASHBOARD_PASSWORD` default to `admin` and `applywizz2026` unless overridden in the environment.
- Submitting with empty fields is blocked by HTML `required` attributes on both inputs.
