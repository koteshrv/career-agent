# Security policy

Report vulnerabilities privately through GitHub: **Security → Report a vulnerability** on the repo the bug lives in
(this one for the compose file, scripts and the CLI bridge; career-agent-api, -web, -seeder or -extension otherwise).
Please do not open a public issue. Expect an answer within 7 days; fixes ship in the next release and are credited
unless you prefer otherwise.

In scope: anything that lets someone other than the person running the install read or change its data, reach the
api or the CLI bridge from another machine or a web page, run code through a job posting (prompt injection into a
CLI with tools), or leak AI keys, tokens or resumes. Out of scope: an install deliberately exposed beyond localhost
without `SELFHOST_PASSWORD`, attacks that need code already running as your user, and the hosted careeragent.fyi
service (report those the same way on career-agent-api).

Supported versions: the latest release. Threat notes: [README → Security notes](README.md#security-notes) and
[docs/BRIDGE_SECURITY.md](docs/BRIDGE_SECURITY.md).
