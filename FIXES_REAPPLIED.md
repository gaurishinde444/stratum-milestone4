# AI analysis and notification fixes

Applied to the teammate's Ayushi_M4 project on 7 December 2026.

## Changes

- Groq chat requests now use `max_completion_tokens` instead of the deprecated `max_tokens` field. Output limits are bounded, including a smaller budget for risk assessment.
- Planning and risk assessment run sequentially. The risk agent receives a compact project summary and is asked for at most four risks, reducing the chance that parallel reservations exhaust the account's per-minute token allowance.
- Provider errors include a short, sanitized provider reason in the failed agent message and backend log. Non-retryable HTTP 400 errors do not repeat the same invalid request. For HTTP 429, retry timing is read from either the response header or the provider's “try again in …s” message, with a small cooldown buffer.
- A new analysis run replaces the saved project blueprint only after it completes successfully. The initial run is still tracked while no successful blueprint exists, and an older concurrent completion cannot overwrite a newer result.
- The faculty notification bell remains yellow, has a white light-theme background and a transparent dark-theme background, and its dropdown closes after five seconds unless hovered.
- The completed-agent marker is centered on the analysis timeline line.

## Verification

- `npm run build` passed.
- `npm test` passed: 64 frontend tests and 29 backend integration tests, including the sequential four-agent end-to-end flow.
- `node --check server/index.mjs` and `node --check server/store.mjs` passed.
- No live Groq request was made; provider behavior cannot be verified without the project's API credentials.

If the provider account is still at its token-per-minute limit after the cooldown, the run may fail with a clear provider message and can be retried after the limit resets.

## Visualization improvements

- Mind maps now use a clear root → branch → child structure with separate links, individual branch collapse controls, wrapped labels, keyboard selection, and a canvas that scrolls for larger project maps.
- Architecture views now display directional, labeled connections from the workspace blueprint, use expandable canvas width instead of squeezing every component into a fixed row, wrap long layer/technology labels, and show component details and connection counts.
- Blueprint-based architecture fallbacks now use the selected project stack and modules rather than assuming every project has the same frontend, API, database, and integration layers.
- The live workspace prompt now requires project-grounded architecture components, matching edge endpoints, and concise descriptions.
- `npm run build` passed after these changes. Automated test suites were not rerun for this visualization update.

## Student workspace navigation and canvas

- Removed the duplicate Visualize/Learn tabs from the workspace content; the existing two sidebar links now select their own view and show a single active state.
- The workspace heading and short description now match the selected sidebar section.
- Mind-map and architecture canvases use a bounded viewport with internal scrolling, keeping large diagrams from stretching the full page.
- `npm run build` passed. Automated test suites were not rerun for this navigation and viewport update.

## Analysis pipeline and report persistence

Applied on 10 December 2026.

- Vite now ignores the backend SQLite database and WAL files under `server/data`, which were not excluded from its watcher and could trigger a full frontend reload while data was being saved.
- The documentation page now loads the newest saved report for the selected project, so a refresh no longer clears a report that was already stored by the backend.
- The planner prompt asks for a shorter response. If the provider still rejects or returns invalid planner JSON, the other agents can finish with an explicitly labeled baseline milestone plan derived from the project scope. The planner step explains that fallback to the student.
- When an AI plan adjustment fails, the saved milestone progress and existing plan are retained.
- Local environment files, build output, and SQLite runtime databases are ignored by Git.

## Verification and limits

- `npm run build` passed.
- `npm test` passed: 64 frontend tests and 33 backend integration tests.
- No live AI-provider request or manual browser session was run. The fallback behavior is covered by code structure but was not exercised by the existing automated tests.

## Email password recovery

Applied on 10 December 2026.

- Replaced the insecure email-plus-new-password form with a request-link screen and a separate password form opened from the emailed link.
- Added SMTP delivery through Nodemailer. Configure `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, and the trusted `APP_BASE_URL` in the private backend `.env`.
- Reset links use a random one-time token, store only its hash in SQLite, and expire after 30 minutes. Requests do not disclose whether an email has an account; reset links are rate-limited, and a successful reset revokes existing sessions and outstanding links.
- Browser-only demo mode cannot send recovery emails; it now explains that the authenticated backend and SMTP are required.

## Verification and limits

- `npm run build` passed, and `node --check server/index.mjs` / `node --check server/store.mjs` passed.
- No real SMTP credentials were available, so delivery, inbox placement, and the email link were not exercised against a provider. Configure `.env` before trying the live flow.

## Student and faculty notifications

Applied on 10 December 2026.

- Added a student dashboard notifications panel that lists faculty feedback with the teacher name, project title, comment, and timestamp. New feedback is checked when the dashboard opens, when the browser tab regains focus, and every 20 seconds while the dashboard remains open. Opening a project from the panel marks that note as read.
- Extended the existing faculty bell and login pop-up with project submission notices showing the student and project title. Opening a submission notice navigates to the Students tab, filters to that student, and highlights the submitted project row.
- Uses the existing saved project and faculty feedback records in both backend and browser demo modes; no mail service, database migration, or new credentials are required.
- `npm run build` passed. No live two-account browser session was available for end-to-end visual verification.

## Faculty review and navigation refinements

Applied on 10 December 2026.

- Restored the complete student idea description in Review Center and added faculty actions to accept the idea, request changes, or reject it. The decision and optional comment are saved as project feedback so the student can see the result in their notification panel.
- Removed the duplicate horizontal faculty feature navigation. Overview, Students, Project monitoring, Messages, Review center, Doubt sessions, AI insights, Calendar, and Reports remain available from the left sidebar, with the active section indicated correctly.
- Refined the doubt-session scheduling form with date and time selection controls.
- `npm run build` passed. A live faculty/student browser walkthrough was not performed.

## Student dashboard and doubt-session UI

Applied on 10 December 2026.

- Added a student welcome card modeled on the faculty dashboard, including a greeting, current date, and project count.
- Added a yellow notification bell at the card’s upper-right corner. It opens a working dropdown backed by the same faculty feedback inbox and read state as the dashboard panel; it refreshes on focus and every 20 seconds.
- Changed doubt-session scheduling to a combined native date-and-time field, removing the extra calendar button so only the browser’s picker icon remains. Constrained the project selector and form fields to the scheduler panel to prevent horizontal overflow into the sessions card.
- `npm run build` passed. No live browser interaction was performed.

## Shared faculty and student doubt sessions

Applied on 10 December 2026.

- Doubt sessions are now stored in the shared backend database in live mode and shared browser storage in demo mode, instead of a faculty-only local list.
- Both dashboards refresh session changes while open. Students see the teacher, project title, topic, scheduled date/time, and each participant’s decision in the dashboard notification panel and bell dropdown. Faculty see session scheduling and student responses in their notification bell and panel; the faculty calendar uses the same shared session data.
- Faculty and student each have independent Accept/Reject actions. The session is accepted only after both accept; faculty can mark it completed afterward. The backend checks participant identity and prevents a user from recording the other participant’s decision.
- Removed the duplicate calendar control; the native combined date/time input now supplies the single picker icon. Session form controls are constrained to the scheduler card.
- `npm run build` passed. `node --check server/index.mjs` and `node --check server/store.mjs` passed. No live two-account browser walkthrough was available.

## Notification, export, and faculty navigation refinements

Applied on 10 December 2026.

- Removed the duplicate student dashboard notification card. Feedback and doubt-session history remains available from the top-right notification bell.
- Updated mind-map and architecture SVG/PDF exports to include a white page background and embedded readable diagram colors, independent of the app's dark theme. Export sizing no longer carries over the on-screen zoom transform.
- Removed the faculty Messages navigation and conversation screen.
- Confirmed the latest backend recognizes the faculty and student doubt-session routes (the smoke requests reached authentication and returned 401, rather than 404). A backend returning “Endpoint not found” is an older server process; the API now tells the user to restart it from the updated project folder.
- `npm run build` and backend syntax checks passed. No manual print dialog or visual browser export was performed.

## Persistent doubt-session notification history

Applied on 10 December 2026.

- Added a database-backed notification event for each scheduled, accepted, rejected, and completed session. Each event is delivered to both the assigned faculty member and the student, and each user has independent read state saved with the event.
- The student and faculty bells now show the event history instead of deriving only the latest state from the session row. The student can accept/reject the current session from its notification entry; both participants’ updates then create new history entries.
- Added matching browser-storage events for demo mode. Live mode persists notification events and read state in SQLite.
- `npm run build` passed. A direct isolated SQLite workflow confirmed both parties receive each event (four events each across schedule, two acceptances, and completion), completion is saved, and mark-all-read clears unread events.

## Student doubt-session responses and Review Center messages

Applied on 10 December 2026.

- Added the project's Doubt sessions panel to the student project page. It shows the scheduled faculty session, current status, and both participants' decisions for that specific project.
- Students can accept or reject a session or propose a different future date and time. A proposed slot creates persistent notification history for both people. Faculty can accept the proposal (updating the booked time) or decline it (keeping the original slot); the student sees the decision in the project and bell history.
- Added the missing Review Center “Send message” button. It saves the typed message as faculty feedback, which appears in the student's project feedback and notification history without requiring a review decision.
- Added an SQLite migration for the proposed-time fields and new notification event types, preserving existing doubt-session history.
- `npm run build` and backend syntax checks passed. An isolated SQLite workflow verified the time-change request reached both accounts and faculty acceptance updated the scheduled slot.

## Doubt-session login alert and timelines

Applied on 11 December 2026.

- Added a student dashboard login pop-up for unread doubt sessions scheduled by faculty. It displays the project, topic, faculty name, and date/time, and links directly to the project's session panel. Closing or opening the session marks that event read while preserving it in the bell history.
- Added an expandable chronological session history in both the student project panel and faculty Doubt sessions tab, showing who scheduled/responded and when.
- Kept faculty accept/reject updates in the same persistent, per-recipient event history. The faculty notification bell and login notification prompt surface the student's decision, with polling refreshing the data.
- `npm run build` passed. Frontend test suite passed (64 tests). Backend integration checks reported success, but the test process did not exit after printing its results and was stopped; no doubt-session-specific integration test exists in the suite.

## Doubt-session 404 and missing student alert fix

Applied on 11 December 2026.

- Student-scoped live API requests now refresh the signed-in student's profile from the active backend before building profile-ID routes. This prevents an old local profile cache from sending doubt-session requests with an ID from another project/database copy.
- The student project panel now loads sessions independently from notification history, so a notification-history request failure no longer hides sessions. If the session feed is available while history is unavailable, unread scheduled sessions still produce a student dashboard pop-up using session data; the local fallback read state is saved per student.
- Doubt-session sync errors now appear on the student dashboard instead of being silently swallowed.
- `npm run build` passed. Restart the backend and Vite from this updated folder so the browser uses the new code and the server on `VITE_API_BASE_URL` has the matching student doubt-session routes.

### Follow-up from the 404 screenshots

- The login pop-up now repeats on each dashboard visit while a scheduled session is still awaiting the student's decision, even if its bell item was previously dismissed. A session scheduled while the student dashboard is open also appears on the next live refresh.
- The shared HTTP error handler now reads the backend's `{ error: ... }` responses as well as `{ message: ... }`, so a stale backend reports the missing route clearly instead of only `Request failed (404)`.
- `npm run build` passed after these changes. The screenshot's 404 indicates the backend currently serving the browser still needs to be restarted from this updated project folder; the current source contains the student time-change and doubt-notification routes.

## Faculty doubt-session notification and scheduling cleanup

Applied on 11 December 2026.

- Faculty-created doubt sessions now count as faculty-confirmed; the student is the only participant asked to accept or reject the offered slot. Existing pending faculty decisions are migrated to accepted so current sessions follow the same flow.
- Removed the redundant faculty “Accept session” and “Reject session” controls. Faculty can still accept a student's proposed time change or keep the original slot, and can mark a mutually accepted session complete.
- Added the actioner's user ID to notification records returned by the server and browser demo. Faculty bells/pop-ups now omit events generated by that faculty member while retaining them in the full session timeline; student responses remain visible to faculty.
- Reworked faculty session cards into an aligned, readable vertical layout to prevent long project titles from squeezing the date, status, and actions into narrow columns.

## Documentation report generation fix

Applied on 12 December 2026.

- Fixed the backend report builder, which attempted to format a timestamp from an undefined `notification` variable. It now uses the current date in the `Asia/Kolkata` timezone.
- Verified the methodology and progress report-generation integration test passes and `npm run build` succeeds.
