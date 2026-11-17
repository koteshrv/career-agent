// Copy of career-agent-api src/search/nlquery.ts (branch api-nl-search). Keep in step with it; the API will run the same parser server-side.
// Here it fills the search box's removable chips and the structured params sent to /v1/jobs.
/**
 * Natural-language job search: "java backend bangalore 3-5 yrs 20 lpa remote ok" -> filters + leftover text.
 * Deterministic (regex + word lists, no LLM). Not wired into any route yet.
 *
 * Filter -> column (jobs table unless noted); the caller builds the SQL:
 *   cities           -> cities && $arr            (0030; canonical names: Bengaluru, Gurugram, ...)
 *   country          -> country_code = 'IN'
 *   workplace        -> workplace_type = $v
 *   remote           -> workplace_type = 'remote' OR the job allows remote ("remote ok": remote=true without workplace)
 *   yoe_min/yoe_max  -> range overlap: job.yoe_min <= q.yoe_max AND job.yoe_max >= q.yoe_min (null side = open)
 *   fresher          -> yoe_min IS NULL OR yoe_min <= 1, or seniority IN ('intern','entry')
 *   seniority        -> seniority = $v            (0030; intern|entry|mid|senior|lead|director|executive)
 *   salary_lpa_min/max -> derived LPA from structured_metadata (salary_min/max, currency INR, salary_period) - enrichment v2
 *   notice_max_days  -> structured_metadata.notice_period_days <= $n (null = unknown, keep) - enrichment v2
 *   skills           -> skills && $arr (any) or @> (all)  (0030; lower-case canonical names from SKILLS below)
 *   job_category     -> job_category = $v         (0030)
 *   company_type     -> no column yet (gcc|product|startup|mnc|service); needs a company classification
 *   employment_type  -> employment_type = $v
 *   text             -> existing `q` full-text search
 */

export interface NlFilters {
  cities?: string[]; country?: 'IN'; remote?: boolean; workplace?: 'remote' | 'hybrid' | 'onsite';
  yoe_min?: number; yoe_max?: number; fresher?: boolean; seniority?: string;
  salary_lpa_min?: number; salary_lpa_max?: number; notice_max_days?: number;
  skills?: string[]; job_category?: string; company_type?: string;
  employment_type?: 'full_time' | 'internship' | 'contract' | 'part_time';
}
export interface ParsedQuery { text: string; filters: NlFilters; explain: string[] }

// ---- vocabulary ----------------------------------------------------------------------------------------------

/** canonical -> aliases (all lower-case). Order of keys is irrelevant; longest alias wins. */
const CITY_DEFS: Record<string, string> = {
  Bengaluru: 'bengaluru|bangalore|blr|bengalooru', Hyderabad: 'hyderabad|secunderabad|hyd|cyberabad', Mumbai: 'mumbai|bombay',
  'Navi Mumbai': 'navi mumbai', Thane: 'thane', Pune: 'pune|poona', Chennai: 'chennai|madras', Kolkata: 'kolkata|calcutta',
  Delhi: 'delhi|new delhi', Gurugram: 'gurugram|gurgaon|ggn', Noida: 'noida|greater noida', Ghaziabad: 'ghaziabad', Faridabad: 'faridabad',
  Ahmedabad: 'ahmedabad|amdavad', Gandhinagar: 'gandhinagar', Jaipur: 'jaipur', Lucknow: 'lucknow', Kanpur: 'kanpur',
  Indore: 'indore', Bhopal: 'bhopal', Nagpur: 'nagpur', Nashik: 'nashik', Surat: 'surat', Vadodara: 'vadodara|baroda',
  Coimbatore: 'coimbatore|kovai', Madurai: 'madurai', Kochi: 'kochi|cochin|ernakulam', Thiruvananthapuram: 'thiruvananthapuram|trivandrum',
  Kozhikode: 'kozhikode|calicut', Mysuru: 'mysuru|mysore', Mangaluru: 'mangaluru|mangalore', Hubballi: 'hubballi|hubli',
  Visakhapatnam: 'visakhapatnam|vizag', Vijayawada: 'vijayawada', Tirupati: 'tirupati', Warangal: 'warangal',
  Bhubaneswar: 'bhubaneswar', Patna: 'patna', Ranchi: 'ranchi', Jamshedpur: 'jamshedpur', Guwahati: 'guwahati',
  Chandigarh: 'chandigarh', Mohali: 'mohali', Dehradun: 'dehradun', Ludhiana: 'ludhiana', Amritsar: 'amritsar',
  Raipur: 'raipur', Goa: 'goa|panaji', Puducherry: 'puducherry|pondicherry', Tiruchirappalli: 'tiruchirappalli|trichy',
  Hosur: 'hosur', Kolhapur: 'kolhapur', Jodhpur: 'jodhpur', Udaipur: 'udaipur', Agra: 'agra', Varanasi: 'varanasi',
  Prayagraj: 'prayagraj|allahabad', Srinagar: 'srinagar', Jabalpur: 'jabalpur',
  'Chhatrapati Sambhajinagar': 'chhatrapati sambhajinagar|aurangabad',
};
const NCR = ['Delhi', 'Gurugram', 'Noida', 'Ghaziabad', 'Faridabad'];

/** One line per skill: canonical: alias|alias. Canonical is what the jobs.skills column holds (lower-cased tech_stack). */
const SKILL_LINES = `
java: java
javascript: js|javascript|ecmascript
typescript: ts|typescript
python: python|python3|py3
c++: c++|cpp
c#: c#|csharp|c sharp
golang: golang|go lang
kotlin: kotlin
swift: swift
objective-c: objective-c|objective c|objc
scala: scala
ruby: ruby
php: php
rust: rust
perl: perl
r: r programming|r language|rstudio
c: c programming|c language
dart: dart
lua: lua
haskell: haskell
elixir: elixir
erlang: erlang
clojure: clojure
groovy: groovy
matlab: matlab
julia: julia
bash: bash|shell scripting|shell script
powershell: powershell
sql: sql
pl/sql: pl/sql|plsql
t-sql: t-sql|tsql
cobol: cobol
abap: abap
vba: vba
solidity: solidity
verilog: verilog
vhdl: vhdl
react: react|reactjs|react.js|react js
react native: react native
angular: angular|angularjs|angular.js
vue: vue|vuejs|vue.js
next.js: next.js|nextjs|next js
nuxt: nuxt|nuxtjs
svelte: svelte|sveltekit
jquery: jquery
html: html|html5
css: css|css3
sass: sass|scss
tailwind: tailwind|tailwindcss|tailwind css
bootstrap: bootstrap
redux: redux
webpack: webpack
vite: vite
graphql: graphql
rest api: rest api|rest apis|restful|restful api
websocket: websocket|websockets
gatsby: gatsby
storybook: storybook
three.js: three.js|threejs
d3.js: d3.js|d3js
webassembly: webassembly|wasm
node.js: node|nodejs|node.js|node js
express.js: express.js|expressjs
nestjs: nestjs|nest.js
spring boot: spring boot|springboot|spring framework
hibernate: hibernate
django: django
flask: flask
fastapi: fastapi
ruby on rails: ruby on rails|rails|ror
laravel: laravel
symfony: symfony
.net: .net|dotnet|dot net|asp.net|.net core|dotnet core
microservices: microservices|microservice
grpc: grpc
kafka: kafka|apache kafka
rabbitmq: rabbitmq
activemq: activemq
celery: celery
junit: junit
maven: maven
gradle: gradle
android: android
ios: ios
flutter: flutter
xamarin: xamarin
ionic: ionic
jetpack compose: jetpack compose
swiftui: swiftui
mysql: mysql
postgresql: postgres|postgresql|psql
mongodb: mongo|mongodb
redis: redis
elasticsearch: elasticsearch|elastic search|elk
cassandra: cassandra
dynamodb: dynamodb
sqlite: sqlite
mariadb: mariadb
neo4j: neo4j
couchbase: couchbase
sql server: sql server|mssql|ms sql
teradata: teradata
snowflake: snowflake
bigquery: bigquery
redshift: redshift
databricks: databricks
spark: spark|pyspark|apache spark
hadoop: hadoop
hive: hive
flink: flink
presto: presto|trino
airflow: airflow
dbt: dbt
etl: etl
talend: talend
informatica: informatica
ssis: ssis
ssrs: ssrs
power bi: power bi|powerbi
tableau: tableau
looker: looker
qlik: qlik|qlikview|qlik sense
excel: excel|ms excel|advanced excel
sas: sas
spss: spss
alteryx: alteryx
pandas: pandas
numpy: numpy
scikit-learn: sklearn|scikit-learn|scikit learn
tensorflow: tensorflow
pytorch: pytorch
keras: keras
opencv: opencv
machine learning: ml|machine learning
deep learning: deep learning
nlp: nlp|natural language processing
computer vision: computer vision
llm: llm|llms|large language models
generative ai: genai|gen ai|generative ai
langchain: langchain
mlops: mlops
data warehousing: data warehouse|data warehousing|dwh
data modeling: data modeling|data modelling
a/b testing: a/b testing|ab testing
aws: aws|amazon web services
azure: azure
gcp: gcp|google cloud|google cloud platform
kubernetes: k8s|kubernetes
docker: docker
terraform: terraform
ansible: ansible
puppet: puppet
jenkins: jenkins
ci/cd: ci/cd|cicd|ci cd
github actions: github actions
gitlab: gitlab
git: git
github: github
bitbucket: bitbucket
linux: linux
unix: unix
nginx: nginx
prometheus: prometheus
grafana: grafana
datadog: datadog
splunk: splunk
new relic: new relic|newrelic
helm: helm
argocd: argocd|argo cd
istio: istio
openshift: openshift
openstack: openstack
vmware: vmware
cloudformation: cloudformation
serverless: serverless
jira: jira
confluence: confluence
selenium: selenium
cypress: cypress
playwright: playwright
appium: appium
testng: testng
postman: postman
jmeter: jmeter
cucumber: cucumber
robot framework: robot framework
pytest: pytest
uft: qtp|uft
loadrunner: loadrunner
soapui: soapui
manual testing: manual testing
automation testing: automation testing|test automation
api testing: api testing
performance testing: performance testing
siem: siem
penetration testing: pentest|pen testing|penetration testing
owasp: owasp
iso 27001: iso 27001
burp suite: burp suite|burpsuite
nessus: nessus
cissp: cissp
ceh: ceh
firewall: firewall|firewalls
salesforce: salesforce|sfdc
sap: sap
sap fico: sap fico|fico
servicenow: servicenow|service now
workday: workday
dynamics 365: dynamics 365|d365|ms dynamics
peoplesoft: peoplesoft
sharepoint: sharepoint
power apps: power apps|powerapps
power automate: power automate
mulesoft: mulesoft
tibco: tibco
boomi: boomi
netsuite: netsuite
hubspot: hubspot
zoho: zoho
odoo: odoo
shopify: shopify
magento: magento
wordpress: wordpress
drupal: drupal
aem: aem|adobe experience manager
sitecore: sitecore
pega: pega
appian: appian
uipath: uipath
blue prism: blue prism
automation anywhere: automation anywhere
rpa: rpa
figma: figma
adobe xd: adobe xd
photoshop: photoshop
illustrator: illustrator
after effects: after effects
premiere pro: premiere pro
invision: invision
blender: blender
autocad: autocad
solidworks: solidworks
catia: catia
ansys: ansys
revit: revit
staad pro: staad pro|staad
primavera: primavera
unity: unity|unity3d
unreal engine: unreal engine|unreal
opengl: opengl
cuda: cuda
seo: seo
google analytics: google analytics|ga4
google ads: google ads|adwords
copywriting: copywriting
email marketing: email marketing
social media marketing: smm|social media marketing
tally: tally
gst: gst
quickbooks: quickbooks
ifrs: ifrs
financial modeling: financial modeling|financial modelling
agile: agile
scrum: scrum
six sigma: six sigma
pmp: pmp
itil: itil
tdd: tdd
rtos: rtos
arduino: arduino
raspberry pi: raspberry pi
fpga: fpga
autosar: autosar
plc: plc
scada: scada
labview: labview
iot: iot
ros: ros
blockchain: blockchain
ethereum: ethereum
web3: web3
oauth: oauth
jwt: jwt
sso: sso
kibana: kibana
logstash: logstash
sonarqube: sonarqube
nexus: nexus
ldap: ldap
active directory: active directory
vpn: vpn
tcp/ip: tcp/ip
bgp: bgp
ccna: ccna
ccnp: ccnp
sd-wan: sd-wan|sdwan
palo alto: palo alto
fortinet: fortinet
checkpoint: check point|checkpoint
okta: okta
splunk soar: soar
crowdstrike: crowdstrike
wireshark: wireshark
vue 3: vue3
mobx: mobx
rxjs: rxjs
ngrx: ngrx
jest: jest
mocha: mocha
enzyme: enzyme
lodash: lodash
axios: axios
firebase: firebase
supabase: supabase
prisma: prisma
sequelize: sequelize
typeorm: typeorm
mongoose: mongoose
sqlalchemy: sqlalchemy
pydantic: pydantic
numba: numba
scipy: scipy
matplotlib: matplotlib
seaborn: seaborn
xgboost: xgboost
lightgbm: lightgbm
huggingface: huggingface|hugging face
transformers: transformers
bert: bert
yolo: yolo
nltk: nltk
spacy: spacy
mlflow: mlflow
kubeflow: kubeflow
sagemaker: sagemaker
vertex ai: vertex ai
azure devops: azure devops|ado
cosmos db: cosmos db|cosmosdb
s3: s3
ec2: ec2
lambda: aws lambda
eks: eks
gke: gke
aks: aks
pulumi: pulumi
vault: hashicorp vault
consul: consul
packer: packer
vagrant: vagrant
nagios: nagios
zabbix: zabbix
dynatrace: dynatrace
appdynamics: appdynamics
opentelemetry: opentelemetry|otel
jaeger: jaeger
envoy: envoy
haproxy: haproxy
tomcat: tomcat
jboss: jboss|wildfly
weblogic: weblogic
websphere: websphere
iis: iis
apache: apache httpd
oracle dba: oracle dba
oracle apps: oracle apps|oracle ebs|oracle fusion
oracle cloud: oci|oracle cloud
db2: db2
pgsql: pgsql
hbase: hbase
impala: impala
sqoop: sqoop
nifi: nifi
oozie: oozie
glue: aws glue
emr: emr
athena: athena
kinesis: kinesis
pubsub: pub/sub|pubsub
dataflow: dataflow
dataproc: dataproc
synapse: synapse
adf: azure data factory|adf
`;

export const SKILLS = new Map<string, string>(); // alias -> canonical
for (const line of SKILL_LINES.trim().split('\n')) {
  const i = line.indexOf(': ');
  for (const a of line.slice(i + 2).split('|')) SKILLS.set(a, line.slice(0, i));
}
/** Number of distinct skills known. */
export const SKILL_COUNT = new Set(SKILLS.values()).size;

/** An alias followed by one of these is part of a name (a company), not the skill: "Java Bazaar". */
const SKILL_BLOCK: Record<string, RegExp> = {
  java: /^\s+(?:bazaar|island|coffee|house|chip|sparrow)\b/,
  swift: /^\s+(?:bank|payment|transfer)\b/,
  unity: /^\s+(?:bank|health|group)\b/,
  ruby: /^\s+(?:tuesday|hotels?)\b/,
  spark: /^\s+(?:minda|plug)\b/,
  rust: /^\s+(?:belt)\b/,
};

// ---- helpers -------------------------------------------------------------------------------------------------

const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const altRe = (words: Iterable<string>) => [...words].sort((a, b) => b.length - a.length).map(esc).join('|');
const num = (x: string) => String(Number(x));
const NUM = '(\\d+(?:\\.\\d+)?)';
const MONEY = '(?:₹|(?<![a-z])rs\\.?\\s*|(?<![a-z])inr\\s*)?';
const UNIT = '((?:\\s*(?:lpa|lakhs?|lacs?|lac|crores?|crs?|cr))|l)\\b';
const UNIT_OPT = `(?:${UNIT})?`;
const QUAL_MIN = 'above|min(?:imum)?|at\\s?least|more than|over|greater than|>=?|≥';
const QUAL_MAX = 'up\\s?to|under|below|max(?:imum)?|less than|within|<=?|≤';
const QUAL = `(?:(${QUAL_MIN})|(${QUAL_MAX}))`;
const EXP_UNIT = '(?:yrs?|years?|yoe|exp(?:erience)?)';

const CITY_RE = new RegExp(
  `(?<![a-z0-9])(${altRe([...Object.values(CITY_DEFS).flatMap((v) => v.split('|')), 'delhi ncr', 'delhi/ncr', 'ncr', 'delhi-ncr'])})(?![a-z0-9])`, 'g');
const CITY_LOOKUP = new Map<string, string>();
for (const [canon, v] of Object.entries(CITY_DEFS)) for (const a of v.split('|')) CITY_LOOKUP.set(a, canon);

const SKILL_RE = new RegExp(`(?<![a-z0-9+#.])(${altRe(SKILLS.keys())})(?![a-z0-9+#]|\\.[a-z0-9])`, 'g');

const CATEGORIES: [string, RegExp, boolean, string][] = [ // [category, regex, keep words in text, label]
  ['sales', /\b(?:sales|business development|bdm|bde|inside sales|lead gen(?:eration)?|account executive)\b/, false, 'Sales'],
  ['marketing', /\b(?:marketing|digital marketing|growth marketing|content writer|content marketing|brand manager)\b/, false, 'Marketing'],
  ['hr', /\b(?:hr|human resources|recruiter|recruitment|talent acquisition)\b/, false, 'HR'],
  ['finance', /\b(?:finance|accounting|accountant|accounts|auditor|chartered accountant|fp&a)\b/, false, 'Finance'],
  ['legal', /\b(?:legal|lawyer|advocate|paralegal|compliance)\b/, false, 'Legal'],
  ['customer_support', /\b(?:customer (?:support|service|success|care)|support executive|bpo|call center|call centre)\b/, false, 'Customer support'],
  ['healthcare', /\b(?:healthcare|nurse|nursing|doctor|pharmacist|clinical)\b/, false, 'Healthcare'],
  ['product', /\bproduct (?:manager|management|owner|analyst|lead|head)\b|\bapm\b/, true, 'Product'],
  ['design', /\b(?:ui\/ux|ux|ui designer|designer|graphic design|product designer|visual design)\b/, true, 'Design'],
  ['devops_cloud', /\b(?:devops|sre|site reliability|cloud engineer|platform engineer|cloud architect|devsecops)\b/, true, 'DevOps / Cloud'],
  ['qa_testing', /\b(?:qa|sdet|tester|test engineer|quality assurance|qa engineer)\b/, true, 'QA / Testing'],
  ['security', /\b(?:cyber ?security|infosec|security engineer|security analyst|soc analyst|appsec)\b/, true, 'Security'],
  ['data_ai', /\b(?:data (?:analyst|scientist|engineer|analytics)|analytics|ml engineer|ai engineer|machine learning|business intelligence|bi developer)\b/, true, 'Data / AI'],
  ['core_engineering', /\b(?:mechanical|civil|electrical|manufacturing|production engineer|site engineer|structural)\b/, true, 'Core engineering'],
  ['it_support_infra', /\b(?:system admin(?:istrator)?|sysadmin|network engineer|it support|helpdesk|help desk|desktop support)\b/, true, 'IT support / infra'],
  ['software_engineering', /\b(?:backend|back-end|frontend|front-end|full ?stack|software (?:engineer|developer)|sde|swe|developer|programmer|web developer|mobile developer)\b/, true, 'Software engineering'],
];

const STOP = new Set(['in', 'at', 'for', 'near', 'around', 'job', 'jobs', 'naukri', 'naukriya', 'opening', 'openings', 'vacancy', 'vacancies',
  'hiring', 'wanted', 'chahiye', 'hai', 'ka', 'ki', 'ke', 'me', 'mein', 'wali', 'wala', 'liye', 'ok', 'okay', 'only', 'the', 'a', 'an', 'with', 'from', 'kaam', 'dhundo', 'search', 'find', 'me.']);
const CONNECT = new Set(['and', 'or', '&', '-', '+', '/', ',']);

// ---- parser --------------------------------------------------------------------------------------------------

export function parseQuery(q: string, only?: ReadonlySet<string>): ParsedQuery {
  const f: NlFilters = {};
  // `only` limits which kinds of words are taken out of the text (the search box takes just place, experience and remote).
  let grp = '';
  const on = (g: string) => !only || only.has(g);
  const explain: string[] = [];
  let s = ` ${String(q ?? '').toLowerCase().normalize('NFKC').replace(/[–—]/g, '-').slice(0, 500)} `;
  // Double-quoted runs are exact phrases: keep them out of the filter passes (mirrors career-agent-api src/search/nlquery.ts).
  const phrases = new Map<string, string>();
  s = s.replace(/"([^"]*)"/g, (_, inner: string) => {
    const words = inner.trim().split(/[\s,;()/|']+/).filter(Boolean).slice(0, 6);
    if (!words.length) return ' ';
    const key = `__phrasetoken_${phrases.size}__`;
    phrases.set(key, `"${words.join(' ')}"`);
    return ` ${key} `;
  });
  /** Replace every match with a space when cb accepts it (returns true). */
  const eat = (re: RegExp, cb: (m: string[], off: number) => boolean) => {
    if (!on(grp)) return;
    s = s.replace(re, (...a) => { const m = a.slice(0, -2) as string[]; return cb(m, a[a.length - 2] as number) ? ' ' : m[0]; });
  };
  const mult = (u?: string) => (u && /^\s*cr/.test(u) ? 100 : 1); // crore = 100 lakh
  const lpa = (x: number) => Math.round(x * 100) / 100;

  // Notice period
  grp = 'notice';
  const setNotice = (days: number, label: string) => { if (f.notice_max_days === undefined) { f.notice_max_days = days; explain.push(label); } return true; };
  eat(/\b(?:immediate(?:ly)?\s+(?:joiners?|joining|available|start)|join(?:ing)?\s+immediate(?:ly)?|0\s*days?\s+notice)\b/g,
    () => setNotice(0, 'Notice period: immediate'));
  const days = (n: string, u?: string) => Math.round(Number(n) * (/^m/.test(u ?? '') ? 30 : /^w/.test(u ?? '') ? 7 : 1));
  eat(new RegExp(`\\bnotice(?:\\s+period)?\\s*(?:of|is|:|=|<=?|upto|up to|max|within|under|less than)?\\s*(\\d+)\\s*(days?|d|months?|mos?|weeks?|wks?)?\\b`, 'g'),
    (m) => { const d = days(m[1], m[2]); return setNotice(d, `Notice period: up to ${d} days`); });
  eat(/\b(\d+)\s*(days?|months?|weeks?)\s*(?:of\s+)?notice(?:\s+period)?\b/g, (m) => { const d = days(m[1], m[2]); return setNotice(d, `Notice period: up to ${d} days`); });

  // Salary
  grp = 'salary';
  const setSal = (lo: number | undefined, hi: number | undefined) => {
    if (lo !== undefined && hi !== undefined && lo > hi) [lo, hi] = [hi, lo];
    if (f.salary_lpa_min === undefined && f.salary_lpa_max === undefined) {
      if (lo !== undefined) f.salary_lpa_min = lpa(lo);
      if (hi !== undefined) f.salary_lpa_max = lpa(hi);
      explain.push(lo !== undefined && hi !== undefined ? `Salary: ₹${num(String(lpa(lo)))}–${num(String(lpa(hi)))} LPA`
        : lo !== undefined ? `Salary: ₹${num(String(lpa(lo)))} LPA+` : `Salary: up to ₹${num(String(lpa(hi!)))} LPA`);
    }
    return true;
  };
  eat(new RegExp(`(?<![\\d.])(?:${QUAL}\\s*)?${MONEY}${NUM}${UNIT_OPT}\\s*(?:-|to)\\s*${MONEY}${NUM}${UNIT}`, 'g'),
    (m) => setSal(Number(m[3]) * mult(m[4] ?? m[6]), Number(m[5]) * mult(m[6])));
  eat(new RegExp(`(?<![\\d.])(?:${QUAL}\\s*)?${MONEY}${NUM}(?:\\s*\\+)?${UNIT}(\\s*\\+)?`, 'g'), (m) => {
    const v = Number(m[3]) * mult(m[4]);
    return m[2] ? setSal(undefined, v) : setSal(v, undefined);
  });
  eat(new RegExp(`\\b(?:ctc|salary|package|compensation|pay)\\s*(?:of|is|:|=|around|~)?\\s*(?:${QUAL}\\s*)?${MONEY}${NUM}(?:\\s*(?:-|to)\\s*${NUM})?${UNIT_OPT}(?![\\d.])`, 'g'), (m) => {
    const k = mult(m[5]), a = Number(m[3]) * k, b = m[4] ? Number(m[4]) * k : undefined;
    if (a > 500 || (b ?? 0) > 500) return false; // a rupee figure, not LPA
    return b !== undefined ? setSal(a, b) : m[2] ? setSal(undefined, a) : setSal(a, undefined);
  });

  // Experience
  grp = 'experience';
  const setYoe = (lo: number | undefined, hi: number | undefined, label: string) => {
    if (f.yoe_min === undefined && f.yoe_max === undefined) {
      if (lo !== undefined) f.yoe_min = lo;
      if (hi !== undefined) f.yoe_max = hi;
      if (label) explain.push(label);
    }
    return true;
  };
  eat(/\b(?:fresh(?:er|ers)|fresh graduates?|entry[- ]level|new grads?|new graduates?|graduate trainee|campus hires?|no experience|0 experience)\b/g, () => {
    if (!f.fresher) { f.fresher = true; explain.push('Fresher'); }
    return setYoe(0, 1, '');
  });
  eat(new RegExp(`(?<![\\d.])(\\d+)\\s*(?:-|to)\\s*(\\d+)\\s*\\+?\\s*${EXP_UNIT}\\b`, 'g'), (m) => {
    const a = Number(m[1]), b = Number(m[2]);
    const [lo, hi] = a <= b ? [a, b] : [b, a];
    return setYoe(lo, hi, `Experience: ${lo}–${hi} years`);
  });
  eat(/(?<![\d.\w])(0)\s*-\s*([1-3])(?![\d.\w%])(?!\s*(?:lpa|l\b))/g, (m) => setYoe(0, Number(m[2]), `Experience: 0–${m[2]} years`));
  eat(new RegExp(`(?:${QUAL}\\s*)?(?<![\\d.])(\\d+)\\s*(\\+|plus)?\\s*${EXP_UNIT}\\b\\s*(\\+|plus\\b)?`, 'g'), (m) => {
    const n = Number(m[3]);
    if (m[2]) return setYoe(undefined, n, `Experience: up to ${n} years`);
    if (m[1] || m[4] || m[5]) return setYoe(n, undefined, `Experience: ${n}+ years`);
    return setYoe(n, n, `Experience: ${n} years`);
  });

  // Seniority
  grp = 'seniority';
  const setSen = (v: string, label: string) => { if (!f.seniority) { f.seniority = v; explain.push(`Seniority: ${label}`); } return true; };
  eat(/\b(?:(?:team|tech|technical|technology)\s+)?lead(?![\s-]*(?:gen|generation|qualification|nurturing|scoring|management|conversion|capture|sources?)\b)\b(?!s\b)/g, () => setSen('lead', 'Lead'));
  eat(/\b(?:principal|staff(?=\s+(?:engineer|software|sde|developer|scientist|data|ml|product|designer)))\b/g, () => setSen('lead', 'Lead'));
  eat(/\b(?:senior|sr\.?)(?=\s|$)/g, () => setSen('senior', 'Senior'));
  eat(/\b(?:junior|jr\.?)(?=\s|$)/g, () => setSen('entry', 'Junior'));
  eat(/\bmid[- ]?(?:senior\s+)?level\b/g, () => setSen('mid', 'Mid-level'));
  eat(/\b(?:director|vp|avp|vice president|head of)\b/g, () => setSen('director', 'Director'));
  eat(/\b(?:cto|ceo|cfo|coo|cxo|chief)\b/g, () => setSen('executive', 'Executive'));

  // Employment type (an "intern" is also a seniority)
  grp = 'employment';
  const setEmp = (v: NlFilters['employment_type'], label: string) => { if (!f.employment_type) { f.employment_type = v; explain.push(`Type: ${label}`); } return true; };
  eat(/\b(internships?|interns?)\b/g, (m) => { setEmp('internship', 'Internship'); if (m[1] === 'intern' || m[1] === 'interns') setSen('intern', 'Intern'); return true; });
  eat(/\b(?:contract(?:ual|or)?|c2h|freelance|freelancer|contract to hire)\b/g, () => setEmp('contract', 'Contract'));
  eat(/\bpart[- ]?time\b/g, () => setEmp('part_time', 'Part-time'));
  eat(/\b(?:full[- ]?time|permanent)\b/g, () => setEmp('full_time', 'Full-time'));

  // Work mode
  grp = 'remote';
  eat(/\b(?:remote(?:ly)?[\s-]*(?:ok(?:ay)?|friendly|allowed|possible|optional|acceptable|also|preferred)|(?:ok|okay|open)\s+(?:with|to|for)\s+remote|wfh\s*(?:ok|okay|allowed|possible|optional)|or\s+remote)\b/g,
    () => { if (!f.remote) { f.remote = true; explain.push('Remote OK'); } return true; });
  eat(/\b(?:fully remote|100%\s*remote|remote only|remote[- ]first|work(?:ing)? from home|work from anywhere|wfh|remote|telecommut\w*)\b/g,
    () => { f.remote = true; if (!f.workplace) { f.workplace = 'remote'; explain.push('Work mode: Remote'); } return true; });
  grp = 'workmode';
  eat(/\bhybrid\b/g, () => { if (!f.workplace) { f.workplace = 'hybrid'; explain.push('Work mode: Hybrid'); } return true; });
  eat(/\b(?:on-?site|work from office|wfo|in[- ]office|office[- ]based)\b/g, () => { if (!f.workplace) { f.workplace = 'onsite'; explain.push('Work mode: On-site'); } return true; });

  // Company type
  grp = 'company';
  const setCo = (v: string, label: string) => { if (!f.company_type) { f.company_type = v; explain.push(`Company: ${label}`); } return true; };
  eat(/\b(?:gcc|gccs|global capability cent(?:er|re)s?)\b/g, () => setCo('gcc', 'GCC'));
  eat(/\b(?:product[- ]based|product compan(?:y|ies)|product firms?|product co\b|product startups?)\b/g, () => setCo('product', 'Product'));
  eat(/\b(?:service[- ]based|services? compan(?:y|ies)|it services|service firms?)\b/g, () => setCo('service', 'Service-based'));
  eat(/\b(?:startups?|start-ups?)\b/g, () => setCo('startup', 'Startup'));
  eat(/\b(?:mncs?|multinationals?)\b/g, () => setCo('mnc', 'MNC'));

  // Location
  grp = 'location';
  eat(/\b(?:pan[- ])?india\b|\bindian\b/g, () => { if (!f.country) { f.country = 'IN'; explain.push('Country: India'); } return true; });
  const cities: string[] = [];
  eat(CITY_RE, (m) => {
    const a = m[1];
    const add = a.includes('ncr') ? NCR : [CITY_LOOKUP.get(a)!];
    for (const c of add) if (!cities.includes(c)) { cities.push(c); explain.push(a.includes('ncr') ? `City: ${c} (NCR)` : `City: ${c}`); }
    return true;
  });
  if (cities.length) { f.cities = cities; f.country = 'IN'; }

  // Category (some words stay in the text: the title still has to match)
  for (const [cat, re, keep, label] of CATEGORIES) {
    if (!re.test(s)) continue;
    if (f.job_category || !on('category')) continue;
    f.job_category = cat; explain.push(`Category: ${label}`);
    if (!keep) s = s.replace(new RegExp(re.source, 'g'), ' ');
  }

  // Skills
  const skills: string[] = [];
  const src = s;
  grp = 'skills';
  eat(SKILL_RE, (m, off) => {
    const block = SKILL_BLOCK[m[1]];
    if (block && block.test(src.slice(off + m[0].length))) return false;
    const c = SKILLS.get(m[1])!;
    if (!skills.includes(c)) { skills.push(c); explain.push(`Skill: ${c}`); }
    return true;
  });
  if (skills.length) f.skills = skills;

  // Leftover text
  let toks = s.replace(/[;|()]/g, ' ').split(/\s+/).map((t) => t.replace(/^[,:]+|[,:]+$/g, '')).filter((t) => t && !STOP.has(t));
  const isJunk = (t: string) => CONNECT.has(t);
  while (toks.length && isJunk(toks[0])) toks.shift();
  while (toks.length && isJunk(toks[toks.length - 1])) toks.pop();
  toks = toks.filter((t, i) => !(isJunk(t) && isJunk(toks[i - 1] ?? 'x')));
  toks = toks.map((t) => phrases.get(t) ?? t);
  return { text: toks.join(' '), filters: f, explain };
}

const BOX = new Set(['location', 'experience', 'remote']);
/** Legacy helper: extracts place, experience and remote filters; kept for backward compatibility. */
export function detectBox(q: string): ParsedQuery {
  const r = parseQuery(q, BOX);
  return r.explain.length ? r : { text: q.trim(), filters: {}, explain: [] };
}

export interface SearchHint {
  id: string;
  label: string;
  filterKey: string;
  filterValue: string;
  updates: Record<string, string>;
  cleanQ: string;
}

/**
 * Recognised structured hints that are safe and obvious (city, remote, experience).
 * Offered as optional suggestions to click ("Apply filter: Pune"), never auto-applied.
 */
export function detectSearchHints(q: string, currentParams?: URLSearchParams): SearchHint[] {
  const hints: SearchHint[] = [];
  const text = (q || '').trim();
  if (!text) return hints;

  // 1. Location / City
  const loc = parseQuery(text, new Set(['location']));
  if (loc.filters.cities?.length) {
    const activeCities = (currentParams?.get('cities') || '')
      .split(',')
      .map((c) => c.trim().toLowerCase())
      .filter(Boolean);
    for (const city of loc.filters.cities) {
      if (!activeCities.includes(city.toLowerCase())) {
        hints.push({
          id: `city:${city}`,
          label: `Apply filter: ${city}`,
          filterKey: 'cities',
          filterValue: city,
          updates: { cities: city },
          cleanQ: loc.text,
        });
      }
    }
  }

  // 2. Work mode / Remote
  const remote = parseQuery(text, new Set(['remote', 'workmode']));
  const workplace = remote.filters.workplace || (remote.filters.remote ? 'remote' : undefined);
  if (workplace) {
    const activeWorkplace = currentParams?.get('workplace_type');
    if (activeWorkplace !== workplace) {
      const modeLabel = workplace === 'remote' ? 'Remote' : workplace === 'hybrid' ? 'Hybrid' : 'On-site';
      hints.push({
        id: `workplace:${workplace}`,
        label: `Apply filter: ${modeLabel}`,
        filterKey: 'workplace_type',
        filterValue: workplace,
        updates: { workplace_type: workplace },
        cleanQ: remote.text,
      });
    }
  }

  // 3. Experience
  const exp = parseQuery(text, new Set(['experience']));
  if (exp.filters.yoe_min !== undefined || exp.filters.yoe_max !== undefined || exp.filters.fresher) {
    const activeMin = currentParams?.get('yoe_min');
    const activeMax = currentParams?.get('yoe_max');
    const minStr = exp.filters.yoe_min !== undefined ? String(exp.filters.yoe_min) : undefined;
    const maxStr = exp.filters.yoe_max !== undefined ? String(exp.filters.yoe_max) : undefined;
    const alreadyMatches = (minStr === undefined || activeMin === minStr) && (maxStr === undefined || activeMax === maxStr);
    if (!alreadyMatches) {
      const expLabel = exp.filters.fresher
        ? 'Fresher'
        : exp.filters.yoe_min !== undefined && exp.filters.yoe_max !== undefined
        ? exp.filters.yoe_min === exp.filters.yoe_max
          ? `${exp.filters.yoe_min} yrs`
          : `${exp.filters.yoe_min}–${exp.filters.yoe_max} yrs`
        : exp.filters.yoe_min !== undefined
        ? `${exp.filters.yoe_min}+ yrs`
        : `Up to ${exp.filters.yoe_max} yrs`;
      hints.push({
        id: `yoe:${minStr ?? ''}-${maxStr ?? ''}`,
        label: `Apply filter: ${expLabel}`,
        filterKey: 'yoe',
        filterValue: `${minStr ?? ''}-${maxStr ?? ''}`,
        updates: {
          ...(minStr !== undefined ? { yoe_min: minStr } : {}),
          ...(maxStr !== undefined ? { yoe_max: maxStr } : {}),
        },
        cleanQ: exp.text,
      });
    }
  }

  return hints;
}
