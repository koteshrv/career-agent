# Companies we track but cannot pull yet (recheck quarterly)

Listing a company here keeps it "tracked, not hidden". Found by the 2026-11-14 research pass; each line says why nothing is pulled.

| Company | State | Why / what would change it |
|---|---|---|
| Nykaa | provider `skima` exists; board 0 jobs | careers.nykaa.com says "no postings"; re-add the board when it posts |
| PolicyBazaar | no feed | static page, 3 standing roles; hires via LinkedIn/Naukri |
| Byju's | no feed | in insolvency, careers pages dead |
| Dabur, Bharat Forge, Vedanta | no external ATS | email / LinkedIn only (Vedanta: internal Darwinbox) |
| ICICI Prudential Life, ICICI Lombard | blocked | Akamai shield (403 even on robots.txt). One polite browser attempt allowed, then respect it; no VPN rotation or fingerprint tricks |
| ICICI Bank | needs provider | job payload AES-encrypted client side (careers.icici.bank.in) |
| Meta | needs provider | ~1,370 jobs: public `/jobsearch/sitemap.xml` + JSON-LD on each job page |
| Shopify | needs provider | ~25 jobs, server-rendered at /careers/search |
| McKinsey | needs provider | Akamai-blocked for plain HTTP; Avature backend, browser transport |
| Cleartrip | needs filter | its TurboHire board is Flipkart Group's (7,514 jobs); only the 119 Cleartrip ones are wanted |
| Indian Army (joinindianarmy.nic.in) | respect | hard image captcha |
| Maruti Suzuki | needs provider | custom param.ai portal |
