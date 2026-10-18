"""
fetcher.jd_quality.assess against real texts stored in final_seeder.db. No network:
    python tests/test_jd_quality.py        (also collected by pytest)
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from fetcher.jd_quality import CAP, assess

# Real job descriptions that must pass (incl. short ones and a non-English one).
GOOD = {
    "epam": (
        "We are looking for a Senior Performance Analyst to join our forward-thinking team. This role requires a highly "
        "motivated professional who will lead and drive performance testing activities, ensuring the delivery of robust and "
        "scalable solutions. Responsibilities Develop and implement performance testing scenarios in alignment with project "
        "requirements Conduct non-functional testing to ensure system robustness and efficiency Collaborate with team members "
        "to identify and resolve performance bottlenecks Monitor system performance post-implementation and suggest "
        "improvements Define performance metrics and create reports for stakeholders Provide insights and optimizations for "
        "REST APIs and GraphQL schemas Requirements Residence in Ukraine (remote work eligible only for candidates based in "
        "Ukraine) Minimum 4 years of experience in performance analysis or a related field Proficiency in REST services and "
        "GraphQL schemas testing Skills in Oracle SQL and knowledge of Git, GitHub Familiarity with continuous integration "
        "tools such as Jenkins and GitHub Actions Competency in Java or Kotlin programming languages Understanding of "
        "performance testing tools such as JMeter and Gatling Background in Agile methodologies, including Scrum and Kanban "
        "Knowledge of written and spoken English at Upper-Intermediate level (B2+) or above"
    ),
    # Short, wrapped in a cookie banner, but the duties are there.
    "zoho_short": (
        "We use cookies to improve your experience, personalize content, and analyze traffic. Accept all, decline "
        "non-essential, or manage your preferences. See our Cookie Policy. Manage cookies Accept all Decline non-essential "
        "Zoho Corporation | Full time Technical Support Engineers I'm interested Share job via email Share this job with your "
        "network Job listing Job details Job Information Country India Industry Technology Job Type Full time Job Description "
        "Provide voice-based support to international/domestic customers over the phone (Inbound and Outbound). Build a "
        "rapport with customers with clear and confident communication. Focus on customer satisfaction and "
        "first-time-resolution. Engage with the technical team to provide faster resolutions to technical issues. Work "
        "closely with the technical content team to identify gaps in the help module. Should be willing to work night "
        "shifts. I'm interested"
    ),
    "infogain_short": (
        "As a UAT Test Analyst, you will act as the bridge between laboratory end-users and the system configuration team to "
        "prepare and validate a User Acceptance Testing (UAT) pack for a LIMS implementation. You will facilitate "
        "process-mapping workshops with QC lab staff, author step-by-step manual test scripts in ALM, execute a full "
        "rehearsal dry run to catch system and data defects early, and support business users during formal UAT."
    ),
    # SuccessFactors chrome + "View All Jobs" footer around a real duty list.
    "ntt_successfactors": (
        "Search by Keyword Search by Location Clear Select how often (in days) to receive an alert: Create Alert BPO PE and "
        "Fund accounting Advisor Apply now Date: Oct 4, 2026 Location: Gurgaon, HR, IN Company: NTT DATA Services Roles and "
        "Responsibilities Review Booking Journal Entries basis bank statements and client Review of Bank Reconciliation and "
        "maintaining the respective financial logs Review & Prepare monthly financial reporting package for the Hedge Funds "
        "and Private Equity Funds, including the determination of \"Net Asset Value\" and prepare the Statement of Asset and "
        "Liabilities and Profit and Loss Statement Ensuring fund income and expenses, including management and performance "
        "fees, are accrued for and are in accordance with relevant accounting standards. Accurate and timely processing of "
        "all capital activities including calls and distributions, transfers, rollups, capital commitments and calls. "
        "Apply now Find similar jobs: View All Jobs, Veteran and Transitioning Military Jobs"
    ),
    "bytedance_zh": (
        "前端研发Leader-抖音电商C端 北京 正式 研发 - 前端 职位 ID：A230844 职位描述 1、负责抖音电商相关平台与产品的前端开发工作； "
        "2、推动和改进产品交互，优化产品稳定性和易用性，提升用户体验； 3、通过搭建自动化工具平台和抽象公用组件，提升团队工程效率； "
        "4、制定团队技术规划，保持前端团队整体技术先进性，并提供相关技术指导； 5、负责团队日常管理，搭建和项目推进。 职位要求 "
        "1、计算机相关专业，5年以上Web前端开发经验，有团队管理经验； 2、精通各种Web前端技术，熟悉面向对象，函数式编程等常见技术开发模式；"
    ),
}

# reason -> real stored text that is not a job description.
BAD = {
    "empty": "   \n ",
    "placeholder": (
        "Open JobsBusiness Operations CA OfflineDTP DTP CA Wallah – Gopalpura – Jaipur – RJ, Jaipur, Rajasthan, India ..+ 1 "
        "New Member Apply Now Job Description Please enter job description Job Snapshot Updated Date 22-04-2024 Job ID "
        "REC_03924 Department Business Operations CA Offline Location CA Wallah – Gopalpura – Jaipur – RJ, Jaipur, "
        "Rajasthan, India ..+ 1 Employee Type New Member Job Description Please enter job description Share the opportunity "
        "View Similar Jobs Powered by:darwinbox|Privacy Policy"
    ),
    "loading_shell": "Skip to main content Navigation Menu Tree Loading...",
    "nav_only": (
        "×HomeTeamsLocationsJob categoriesMy careerMy applicationsMy profileAccount securitySettingsSign outResources"
        "AccommodationsBenefitsInclusive experiencesHow We HireLeadership principlesWorking at AmazonFAQ"
    ),
    "apply_form": (
        "Application 🌙 Back to roles Cars24 Applications Initiate My Liftoff Full name * Email ID * Mobile number * Upload "
        "Resume * (DOC, DOCX, PDF only) Drag or upload your resume (PDF) Valid formats: DOC, DOCX, PDF. Maximum file size 10 "
        "MB. I consent to the collection and processing of my personal data in accordance with company's privacy policy. "
        "Apply Now"
    ),
    "banner_only": (
        "Back to Jobs Beware of recent job offer scams In light of the recent job scams, we have put together a list of "
        "cautionary points that one should be aware of, before engaging with the offers Legitimate job opportunities at "
        "CoinDCX do not require candidates to pay for interviews or any upfront costs. Be cautious of any requests for "
        "payment as a condition of employment. Please Beware of job offers from unofficial sources like WhatsApp or "
        "Telegram. Always cross-check contact details on CoinDCX's official website or social media profiles to confirm "
        "legitimacy. If something feels off or too good to be true, trust your instincts and proceed with caution. Keep "
        "BUIDLing! Team Read our blog to Know More"
    ),
    "listing_page": (
        "Careers Job Search Saved Jobs Access Application Search jobs at Accenture R Filters Clear filters Location Search "
        "locations Results Sort by Newest Click here to view our equal opportunity and other employment statements."
    ),
    "error_page": (
        "Skip to main content The page you are looking for doesn't exist. Search for Jobs Follow Us Privacy Notice & Do Not "
        "Sell or Share My Personal Information © 2026 Workday, Inc. All rights reserved."
    ),
    "metadata_only": (
        "View More Jobs Sales Manager-Mortgages Bharat Business-Bharat Business Loans-Marketing Branches Ops Rawatsar, "
        "Rajasthan, India HOT JOB BE THE FIRST TO APPLY APPLY NOW JOB INFO Job Identification 237315 Job Category Commercial "
        "Bank Posting Date 10/01/2026, 10:29 AM Apply Before 10/21/2026, 12:00 AM Degree Level Bachelor's Degree Job "
        "Schedule Full time Job Shift Day Locations 16-Sardar Sahar Road,, Rawatsar, Rajasthan, 335524, IN"
    ),
    "boilerplate_only": (
        "Coforge is an equal opportunities employer and welcomes applications from all sections of society and does not "
        "discriminate on grounds of race, religion, or belief, ethnic or national origin, disability, age, citizenship, "
        "marital, domestic or civil partnership status, sexual orientation, or gender identity, or any other basis as "
        "protected by applicable law. Apply Copy linkShare Back"
    ),
    "too_short": (
        "Increase revenue and reach with our Broadcast & Streaming solutions. Cloud modernization. Streaming unification. "
        "Monetization. Marketplace."
    ),
    "teaser": (
        "We are looking for a DevOps Specialist with strong expertise in Microsoft Azure to help design, build, and optimize "
        "cloud-native platforms that power innovative AI solutions. In this role, you will wo..."
    ),
    "escaped_html": GOOD["epam"].replace("Responsibilities", "&lt;p&gt;&lt;strong&gt;Responsibilities&lt;/strong&gt;&lt;/p&gt;"),
    "truncated_cap": (GOOD["epam"] + " ") * 4,  # cut to CAP below
}
BAD["truncated_cap"] = BAD["truncated_cap"][:CAP]

PLACEHOLDERS = [
    "Job Description Submit your application now",
    "Apply ApplyBack",
    "Hiring Powered By PyjamaHR",
    "Open JobsNetworkTerritory Manager - HDO Territory Manager - HDO Bhatinda, Punjab, India ..+ 2 Employee Apply Now No job "
    "description at the moment! Sometimes the best opportunities are still in the works. If the details spark your interest, "
    "feel free to go ahead and apply. Job Snapshot Updated Date 30-09-2026 Job ID Job_10904 Function Network",
    "Open JobsSNOPManager Manager SNOP Permanent Apply Now Job Description Job Snapshot Updated Date 26-04-2023 Job ID "
    "Job33691 Department SNOP Location GGN_HQ05 # (Haryana), Gurgaon, Haryana, India Employee Type Permanent Job "
    "Description Share the opportunity View Similar Jobs Powered by:darwinbox|Privacy Policy",
]

CLOSED = [
    "You can't view this job because it's not available at this time.",
    "Search by Keyword Search by Location Show More Options Clear Select how often (in days) to receive an alert: Create "
    "Alert Sorry, this position has been filled.",
    "Skip to main content. This job is no longer available. You may also VIEW ALL JOBS. Personal Job Assistant Ask Me "
    "Something Attachment",
    "This job is no longer accepting applications. Back",
    "首页 所有职位 产品与技术 我们的文化 成长与回报 校园招聘 登录 该职位已下线查看工作机会",
    # Google: a page of search results ending in the notice.
    "Back to jobs search Jobs search results 3,292 jobs matched Senior Network Engineer, Sovereign Operations Account "
    "Manager, Gaming and Apps Karachi, Pakistan Senior Technical Program Manager, Pixel Device Core SW Mountain View, CA, "
    "USA showing 1 to 20 of 3292 rows navigate_next go to next page arrow_back Back to jobs search Job not found. This job "
    "may have been taken down. Search again Careers Main menu Google apps",
]


def test_good_jds_pass():
    for name, text in GOOD.items():
        q = assess(text)
        assert q["ok"] and q["reason"] is None and not q["closed"], (name, q)
        assert q["chars"] == len(text.strip())


def test_each_reason():
    for reason, text in BAD.items():
        q = assess(text)
        assert not q["ok"] and q["reason"] == reason and not q["closed"], (reason, q)


def test_short_marketing_only_page_is_not_a_jd():
    """
    Under ~1,500 chars two signals are cheap to trip by accident - a "Full-time"
    line plus a company blurb - which let marketing/nav-only pages through.
    """
    junk = (
        "Associate Staff Consultant, Operations | SmartRecruiters Google Chrome Microsoft Edge "
        "Apple Safari Associate Staff Consultant, Operations Full-time Service Region: UCC "
        "Company Description We are Acme. We are a digital product engineering company that is "
        "scaling in a big way. We build products, services and experiences that inspire, excite "
        "and delight, at scale, across all devices and digital mediums. Our people exist everywhere "
        "in the world and our work culture is dynamic and non-hierarchical. We are looking for great "
        "new colleagues. That is where you come in. Job Location Google Maps requires functional "
        "cookies to be enabled. Privacy Notice Imprint Refer a friend share this job."
    )
    assert assess(junk) == {"ok": False, "reason": "banner_only", "closed": False, "chars": len(junk)}
    # The same page with actual duties on it still passes.
    real = junk + (" Responsibilities: you will design and maintain the billing systems, and work "
                   "closely with product stakeholders. Requirements: 5+ years of experience in operations.")
    assert assess(real)["ok"]
    # Above the short-text band the floor stays at two signals.
    assert assess(junk.replace("That is where you come in.", "That is where you come in. " + "filler word " * 150))["ok"]


def test_placeholders():
    for text in PLACEHOLDERS:
        assert assess(text)["reason"] == "placeholder", text


def test_closed_postings():
    for text in CLOSED:
        q = assess(text)
        assert q == {"ok": False, "reason": "closed_posting", "closed": True, "chars": len(text)}, (text, q)


def test_closed_phrase_inside_a_real_jd_is_not_closed():
    text = GOOD["epam"] + " The position will stay open until it has been filled; applications are reviewed weekly."
    assert assess(text)["ok"]


def test_none_and_html():
    assert assess(None)["reason"] == "empty"
    assert assess("<div><p> </p></div>")["reason"] == "empty"
    assert assess("<p>" + GOOD["epam"] + "</p>")["ok"]  # real tags are just stripped



def test_site_menu_text_is_nav_only():
    import json
    from pathlib import Path
    chrome = json.loads((Path(__file__).parent / "fixtures" / "jd-page-chrome.json").read_text(encoding="utf-8"))
    nav = chrome["persistent_nav"]["text"]  # Persistent's mega-menu, 1,126 chars that used to pass
    assert assess(nav) == {"ok": False, "reason": "nav_only", "closed": False, "chars": len(nav)}
    menu = "\n".join(["Services", "Industries", "Client Success", "Insights", "About", "Careers", "Contact"] * 3)
    assert assess(menu * 3)["reason"] == "nav_only"
    # Real JDs: bullets glued without separators, one-item-per-line lists, Chinese lines.
    glued = ("Preparing & managing the annual operating planLong term strategic planning and liquidity management"
             "Analysis of variance from plan and business targetsDriving business profitability by working with teams") * 3
    assert assess(glued)["reason"] != "nav_only"
    lines = "\n".join(["Python", "Django", "AWS", "Kafka", "Docker"] * 4) + "\nRequirements: 5+ years of experience."
    assert assess(lines)["reason"] != "nav_only"
    zh = "\n".join(["类别: 后端", "类型: 正式"] + ["1、负责AI异构计算基础设施的中长期架构设计与演进，建设端到端效率架构；"] * 16)
    assert assess(zh)["reason"] != "nav_only"


def test_requisition_is_not_the_italian_requisiti_signal():
    from fetcher.jd_quality import signals
    assert signals("requisition id: 1691273") == 0
    assert signals("requisiti: laurea in informatica") == 1

if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("ok", name)
