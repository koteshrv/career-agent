set -e
rm -rf ext && cp -r ~/wt/ext-fix/.output/chrome-mv3 ext
grep -rl "https://api.careeragent.fyi" ext | xargs sed -i 's#https://api.careeragent.fyi#http://127.0.0.1:8791#g'
node -e '
const f="ext/manifest.json",m=JSON.parse(require("fs").readFileSync(f));
m.web_accessible_resources=[{resources:["*"],matches:["<all_urls>"]}];
require("fs").writeFileSync(f,JSON.stringify(m));'
grep -o "connect-src[^\"]*" ext/manifest.json
