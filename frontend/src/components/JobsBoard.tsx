import { useState, useEffect, useRef, useMemo } from "react"
import { useVirtualizer } from "@tanstack/react-virtual"
import { useSearchParams } from "react-router-dom"
import { Badge } from "@/components/ui/badge"
import { formatISTDate } from "@/lib/datetime"
import { api } from "@/lib/api"
import { useTasks } from "@/lib/useTasks"
import { BriefcaseBusiness, Calendar, ExternalLink, ChevronDown, ChevronUp, Search, Trash2, Check, X, Globe, Filter, Inbox, Sparkles } from "lucide-react"
import { JobModal } from "./JobModal"
import { CompanyLogo } from "./CompanyLogo"
import { useToast } from "./Toast"
import { ConfirmDialog } from "./ConfirmDialog"

let globalJobsCache: Job[] | null = null;

export type Job = {
  id: number
  company: string
  title: string
  url: string
  location: string | null
  status: string
  notes: string | null
  description: string | null
  cover_letter?: string
  tailored_resume?: string
  cold_email?: string
  match_score?: number
  match_reason?: string
  score_tech_stack?: string
  score_experience?: string
  score_domain?: string
  score_culture?: string
  external_id?: string
  yoe?: string
  created_at: string
  applied_at?: string
}

const STATUS_META: Record<string, { label: string; dot: string; badge: string }> = {
  NEW: { label: "Inbox", dot: "bg-status-new", badge: "bg-status-new/15 text-status-new border-status-new/30" },
  SAVED: { label: "Saved", dot: "bg-amber-500", badge: "bg-amber-500/15 text-amber-500 border-amber-500/30" },
  EVALUATED: { label: "Evaluated", dot: "bg-indigo-500", badge: "bg-indigo-500/15 text-indigo-400 border-indigo-500/30" },
  APPLIED: { label: "Applied", dot: "bg-status-applied", badge: "bg-status-applied/15 text-status-applied border-status-applied/30" },
  RESPONDED: { label: "Responded", dot: "bg-sky-500", badge: "bg-sky-500/15 text-sky-400 border-sky-500/30" },
  INTERVIEW: { label: "Interview", dot: "bg-status-interviewing", badge: "bg-status-interviewing/15 text-status-interviewing border-status-interviewing/30" },
  INTERVIEWING: { label: "Interview", dot: "bg-status-interviewing", badge: "bg-status-interviewing/15 text-status-interviewing border-status-interviewing/30" },
  OFFER: { label: "Offer", dot: "bg-emerald-500", badge: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30" },
  HIRED: { label: "Hired", dot: "bg-emerald-600", badge: "bg-emerald-600/15 text-emerald-500 border-emerald-600/30" },
  REJECTED: { label: "Rejected", dot: "bg-status-rejected", badge: "bg-status-rejected/15 text-status-rejected border-status-rejected/30" },
  DISCARDED: { label: "Discarded", dot: "bg-muted-foreground", badge: "bg-muted text-muted-foreground border-border" },
  IGNORED: { label: "Ignored", dot: "bg-status-ignored", badge: "bg-muted text-muted-foreground border-border" },
  TRASH: { label: "Trash", dot: "bg-status-rejected", badge: "bg-muted text-muted-foreground border-border" },
  SKIP: { label: "Skip", dot: "bg-neutral-500", badge: "bg-muted text-muted-foreground border-border" },
}

const TABS: { id: string; label: string }[] = [
  { id: "INBOX", label: "INBOX" },
  { id: "ALL", label: "ALL" },
  { id: "EVALUATED", label: "EVALUATED" },
  { id: "APPLIED", label: "APPLIED" },
  { id: "RESPONDED", label: "RESPONDED" },
  { id: "INTERVIEW", label: "INTERVIEW" },
  { id: "OFFER", label: "OFFER" },
  { id: "HIRED", label: "HIRED" },
  { id: "REJECTED", label: "REJECTED" },
  { id: "DISCARDED", label: "DISCARDED" },
  { id: "SKIP", label: "SKIP" },
]

const TAB_EMPTY: Record<string, string> = {
  INBOX: "No incoming jobs in inbox. Sync Jobs to pull in new roles from your configured sources.",
  ALL: "No active tracked jobs in your pipeline.",
  EVALUATED: "No evaluated jobs found. Select jobs from Inbox or All and click 'Evaluate with AI' to score them.",
  APPLIED: "Nothing applied to yet — move jobs here once you submit an application.",
  RESPONDED: "No company responses recorded yet.",
  INTERVIEW: "No interviews in progress.",
  OFFER: "No offers received yet.",
  HIRED: "No accepted offers yet.",
  REJECTED: "No rejected applications.",
  DISCARDED: "No discarded roles.",
  SKIP: "No skipped roles.",
}

export function JobsBoard() {
  const { toast } = useToast()
  const { completedTasks } = useTasks()
  const [jobs, setJobs] = useState<Job[]>(globalJobsCache || [])
  const [expandedCompanies, setExpandedCompanies] = useState<Record<string, boolean>>({})
  const [searchParams, setSearchParams] = useSearchParams()
  const rawTab = searchParams.get("tab") || "INBOX"
  const initialTab = rawTab === "NEW" ? "INBOX" : rawTab === "INTERVIEWING" ? "INTERVIEW" : rawTab
  const [activeTab, setActiveTab] = useState<string>(initialTab)

  // Update URL when tab changes, without triggering a full remount if possible
  useEffect(() => {
    if (searchParams.get("tab") !== activeTab) {
      setSearchParams({ tab: activeTab }, { replace: true })
    }
  }, [activeTab, setSearchParams])
  const [groupByCompany, setGroupByCompany] = useState(false)
  
  
  const [searchQuery, setSearchQuery] = useState("")
  const [timeFilter, setTimeFilter] = useState<string | null>(null)
  const [levelFilter, setLevelFilter] = useState<string | null>(null)
  const [locationFilter, setLocationFilter] = useState<string | null>(null)
  


  const [sortBy, setSortBy] = useState<"date" | "priority">("priority")
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">("desc")
  const [selectedJob, setSelectedJob] = useState<Job | null>(null)
  const [confirmClearOpen, setConfirmClearOpen] = useState(false)
  const [selectedIds, setSelectedIds] = useState<number[]>([])
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false)
  

  const [showFilters, setShowFilters] = useState(false)
  const filtersRef = useRef<HTMLDivElement>(null)
  const prevCompletedCountRef = useRef(completedTasks.length)

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (filtersRef.current && !filtersRef.current.contains(event.target as Node)) {
        setShowFilters(false)
      }
    }
    document.addEventListener("mousedown", handleClickOutside)
    return () => document.removeEventListener("mousedown", handleClickOutside)
  }, [])

  useEffect(() => {
    fetchJobs()

    const handleFocus = () => {
      fetchJobs()
    }

    window.addEventListener("focus", handleFocus)
    return () => {
      window.removeEventListener("focus", handleFocus)
    }
  }, [])

  // Auto-refresh jobs when a background task completes (e.g. AI eval or Sync finishes)
  useEffect(() => {
    if (completedTasks.length > prevCompletedCountRef.current) {
      fetchJobs()
    }
    prevCompletedCountRef.current = completedTasks.length
  }, [completedTasks.length])

  const moveToTrash = async (jobId: number) => {
    try {
      await api.put(`/api/jobs/${jobId}`, { status: "TRASH" })
      setJobs(prev => prev.map(j => j.id === jobId ? { ...j, status: "TRASH" } : j))
      toast("Moved to Trash", "success")
    } catch (e) {
      toast("Failed to move to Trash", "error")
    }
  }

  const toggleSelect = (id: number) => {
    setSelectedIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id])
  }

  const bulkSetStatus = async (status: string) => {
    const ids = selectedIds
    try {
      await api.post("/api/jobs/bulk-status", { ids, status })
      setJobs(prev => prev.map(j => ids.includes(j.id) ? { ...j, status } : j))
      setSelectedIds([])
      toast(`Moved ${ids.length} job${ids.length > 1 ? "s" : ""} to ${status}`, "success")
    } catch (e) {
      toast("Bulk update failed", "error")
    }
  }

  const bulkDelete = async () => {
    const ids = selectedIds
    setConfirmBulkDelete(false)
    try {
      await api.post("/api/jobs/bulk-delete", { ids })
      setJobs(prev => prev.filter(j => !ids.includes(j.id)))
      setSelectedIds([])
      toast(`Deleted ${ids.length} job${ids.length > 1 ? "s" : ""}`, "success")
    } catch (e) {
      toast("Bulk delete failed", "error")
    }
  }

  const [evaluating, setEvaluating] = useState(false)

  const bulkEvaluate = async () => {
    const ids = selectedIds
    if (ids.length === 0) return
    setEvaluating(true)
    try {
      await api.post("/api/jobs/bulk-evaluate", { ids })
      toast(`AI evaluation queued for ${ids.length} job${ids.length > 1 ? "s" : ""}! Track progress in notifications.`, "success")
      setSelectedIds([])
    } catch (e: any) {
      const msg = e.response?.data?.detail || "Failed to start AI evaluation"
      toast(msg, "error")
    } finally {
      setEvaluating(false)
    }
  }

  const handleClearAll = async () => {
    setConfirmClearOpen(false)
    try {
      const { data } = await api.delete("/api/jobs")
      setJobs([])
      toast(`Cleared ${data.deleted} jobs`, "success")
    } catch (e) {
      toast("Failed to clear jobs", "error")
    }
  }

  const handleDeleteJob = async (jobId: number, silent: boolean = false) => {
    try {
      await api.delete(`/api/jobs/${jobId}`)
      setJobs(prev => prev.filter(j => j.id !== jobId))
      setSelectedJob(null)
      if (!silent) toast("Job deleted", "success")
    } catch (e) {
      if (!silent) toast("Failed to delete job", "error")
    }
  }

  const fetchJobs = async () => {
    try {
      const { data } = await api.get("/api/jobs?limit=20000")
      const mapped = data.map((j: Job) => ({...j, status: j.status || 'NEW'}))
      globalJobsCache = mapped
      setJobs(mapped)
    } catch (e) {
      console.error(e)
    }
  }


  const toggleCompany = (company: string) => {
    setExpandedCompanies(prev => ({ ...prev, [company]: !prev[company] }))
  }

  const renderJobRow = (job: Job, showStatusBadge: boolean, virtualRow?: any) => {
    const loc = job.location && job.location.trim() !== "" ? job.location : null
    const isSelected = selectedIds.includes(job.id)
    const meta = STATUS_META[job.status] || STATUS_META.NEW
    return (
      <div
        key={job.id}
        ref={virtualRow ? rowVirtualizer.measureElement : undefined}
        data-index={virtualRow?.index}
        style={virtualRow ? {
          position: 'absolute',
          top: 0,
          left: 0,
          width: '100%',
          transform: `translateY(${virtualRow.start}px)`,
        } : undefined}
        onClick={(e) => {
          if (!(e.target as HTMLElement).closest('a') && !(e.target as HTMLElement).closest('[data-select]')) {
            setSelectedJob(job)
          }
        }}
        className={`flex items-center gap-3 px-4 py-3 border-b border-border last:border-0 hover:bg-accent/40 cursor-pointer transition-colors ${isSelected ? 'bg-primary/5' : ''}`}
      >
        <button
          data-select
          onClick={(e) => { e.stopPropagation(); toggleSelect(job.id) }}
          className={`w-4 h-4 rounded-sm border flex items-center justify-center shrink-0 transition-colors ${isSelected ? 'bg-primary border-primary' : 'border-border hover:border-ring'}`}
          title="Select"
        >
          {isSelected && <Check className="w-3 h-3 text-primary-foreground" />}
        </button>

        <div className={`w-7 h-7 rounded flex items-center justify-center shrink-0 ${job.external_id ? 'bg-primary/10' : 'bg-accent'}`} title={job.external_id ? "Crowdsourced Job" : "Locally Scraped Job"}>
          {job.external_id ? (
            <Globe className="w-3.5 h-3.5 text-primary" />
          ) : (
            <BriefcaseBusiness className="w-3.5 h-3.5 text-muted-foreground" />
          )}
        </div>
        <CompanyLogo 
          name={job.company} 
          className="w-8 h-8 rounded shrink-0 shadow-sm border border-border" 
          fallbackIcon={job.external_id ? <Globe className="w-2.5 h-2.5 text-primary" /> : null} 
        />

        <div className="min-w-0 flex-1 flex flex-col justify-center">
          <div className="flex items-center gap-2">
            <p className="text-sm font-bold text-foreground truncate">
              {job.company} <span className="text-muted-foreground font-normal">·</span> {job.title}
            </p>
          </div>
          <div className="flex items-center gap-3 text-xs text-muted-foreground mt-0.5">
            {loc && <span className="truncate max-w-[200px]">{loc}</span>}
            <span className="shrink-0">{formatISTDate(job.created_at).split(' ')[0]}</span>
            <span className="shrink-0 italic sm:hidden">{job.match_score !== null && job.match_score !== undefined ? `Score ${job.match_score}%` : "not scored"}</span>
          </div>
        </div>

        {job.match_score !== undefined && job.match_score !== null ? (
          <div 
            className="flex items-center gap-1.5 shrink-0 px-2.5 py-1 rounded-full text-xs font-bold border shadow-xs"
            style={{
              backgroundColor: job.match_score >= 70 ? 'rgba(34, 197, 94, 0.12)' : job.match_score >= 50 ? 'rgba(234, 179, 8, 0.12)' : 'rgba(239, 68, 68, 0.12)',
              color: job.match_score >= 70 ? '#16a34a' : job.match_score >= 50 ? '#ca8a04' : '#dc2626',
              borderColor: job.match_score >= 70 ? 'rgba(34, 197, 94, 0.3)' : job.match_score >= 50 ? 'rgba(234, 179, 8, 0.3)' : 'rgba(239, 68, 68, 0.3)',
            }}
            title={job.match_reason || ''}
          >
            <span className={`w-2 h-2 rounded-full ${job.match_score >= 70 ? 'bg-emerald-500' : job.match_score >= 50 ? 'bg-yellow-500' : 'bg-red-500'}`} />
            <span>{job.match_score}% match</span>
          </div>
        ) : (
          <div className="hidden sm:flex items-center shrink-0 px-2 py-0.5 text-xs text-muted-foreground/60 italic">
            not scored
          </div>
        )}

        {showStatusBadge && (
          <div className="hidden md:flex shrink-0 w-24 justify-end">
            <Badge variant="outline" className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${meta.badge}`}>
              {meta.label}
            </Badge>
          </div>
        )}

        <div className="hidden lg:flex items-center gap-1.5 text-[11px] text-muted-foreground font-medium shrink-0 w-20">
          <Calendar className="w-3.5 h-3.5" />
          {formatISTDate(job.created_at)}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <a href={job.url} target="_blank" rel="noreferrer" className="p-1.5 text-muted-foreground hover:text-foreground hover:bg-accent rounded transition-colors" title="View Job">
            <ExternalLink className="w-4 h-4" />
          </a>
          {job.status !== "TRASH" && (
            <button
              onClick={(e) => { e.stopPropagation(); moveToTrash(job.id) }}
              className="p-1.5 text-muted-foreground hover:text-destructive hover:bg-destructive/10 rounded transition-colors"
              title="Move to Trash"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>
    )
  }

  const tabCounts: Record<string, number> = {
    INBOX: jobs.filter(j => j.status === "NEW" || !j.status).length,
    ALL: jobs.filter(j => j.status !== "NEW" && !["DISCARDED", "IGNORED", "TRASH", "SKIP"].includes(j.status)).length,
    EVALUATED: jobs.filter(j => j.status === "EVALUATED" || (j.match_score !== null && j.match_score !== undefined && j.match_score > 0)).length,
    APPLIED: jobs.filter(j => j.status === "APPLIED").length,
    RESPONDED: jobs.filter(j => j.status === "RESPONDED").length,
    INTERVIEW: jobs.filter(j => j.status === "INTERVIEW" || j.status === "INTERVIEWING").length,
    OFFER: jobs.filter(j => j.status === "OFFER").length,
    HIRED: jobs.filter(j => j.status === "HIRED").length,
    REJECTED: jobs.filter(j => j.status === "REJECTED").length,
    DISCARDED: jobs.filter(j => ["DISCARDED", "IGNORED", "TRASH"].includes(j.status)).length,
    SKIP: jobs.filter(j => j.status === "SKIP").length,
  }

  let tabJobs = jobs.filter(j => {
    const q = searchQuery.toLowerCase()
    return j.title.toLowerCase().includes(q) || j.company.toLowerCase().includes(q)
  })

  // Apply new pipeline chips filters
  if (timeFilter) {
    const now = Date.now()
    tabJobs = tabJobs.filter(j => {
      const created = new Date(j.created_at).getTime()
      if (timeFilter === "24h") return now - created <= 24 * 60 * 60 * 1000;
      if (timeFilter === "3d") return now - created <= 3 * 24 * 60 * 60 * 1000;
      if (timeFilter === "7d") return now - created <= 7 * 24 * 60 * 60 * 1000;
      return true;
    })
  }

  if (levelFilter) {
    tabJobs = tabJobs.filter(j => {
      const t = j.title.toLowerCase()
      if (levelFilter === "Intern") return t.includes("intern")
      if (levelFilter === "Junior") return t.includes("junior") || t.includes("jr") || t.includes("associate")
      if (levelFilter === "Mid") return t.includes("mid") || (!t.includes("senior") && !t.includes("lead") && !t.includes("junior") && !t.includes("intern"))
      if (levelFilter === "Senior") return t.includes("senior") || t.includes("sr") || t.includes("principal")
      if (levelFilter === "Lead") return t.includes("lead") || t.includes("manager") || t.includes("director") || t.includes("staff")
      return true;
    })
  }

  if (locationFilter) {
    tabJobs = tabJobs.filter(j => {
      const loc = (j.location || "").toLowerCase()
      if (locationFilter === "Remote") return loc.includes("remote") || loc.includes("anywhere")
      if (locationFilter === "On-site") return !loc.includes("remote") && !loc.includes("anywhere") && loc.trim().length > 0
      return true;
    })
  }

  if (activeTab === "INBOX") {
    tabJobs = tabJobs.filter(j => j.status === "NEW" || !j.status)
  } else if (activeTab === "ALL") {
    tabJobs = tabJobs.filter(j => j.status !== "NEW" && !["DISCARDED", "IGNORED", "TRASH", "SKIP"].includes(j.status))
  } else if (activeTab === "EVALUATED") {
    tabJobs = tabJobs.filter(j => j.status === "EVALUATED" || (j.match_score !== null && j.match_score !== undefined && j.match_score > 0))
  } else if (activeTab === "APPLIED") {
    tabJobs = tabJobs.filter(j => j.status === "APPLIED")
  } else if (activeTab === "RESPONDED") {
    tabJobs = tabJobs.filter(j => j.status === "RESPONDED")
  } else if (activeTab === "INTERVIEW") {
    tabJobs = tabJobs.filter(j => j.status === "INTERVIEW" || j.status === "INTERVIEWING")
  } else if (activeTab === "OFFER") {
    tabJobs = tabJobs.filter(j => j.status === "OFFER")
  } else if (activeTab === "HIRED") {
    tabJobs = tabJobs.filter(j => j.status === "HIRED")
  } else if (activeTab === "REJECTED") {
    tabJobs = tabJobs.filter(j => j.status === "REJECTED")
  } else if (activeTab === "DISCARDED") {
    tabJobs = tabJobs.filter(j => ["DISCARDED", "IGNORED", "TRASH"].includes(j.status))
  } else if (activeTab === "SKIP") {
    tabJobs = tabJobs.filter(j => j.status === "SKIP")
  }

  tabJobs = [...tabJobs].sort((a, b) => {
    if (activeTab === "EVALUATED") {
      const scoreA = a.match_score ?? -1
      const scoreB = b.match_score ?? -1
      if (scoreA !== scoreB) {
        return sortOrder === "desc" ? scoreB - scoreA : scoreA - scoreB
      }
    }
    if (sortBy === "priority") {
      const scoreA = a.match_score ?? -1
      const scoreB = b.match_score ?? -1
      return sortOrder === "desc" ? scoreB - scoreA : scoreA - scoreB
    } else {
      const timeA = new Date(a.created_at).getTime()
      const timeB = new Date(b.created_at).getTime()
      return sortOrder === "desc" ? timeB - timeA : timeA - timeB
    }
  })

  
  const companyJobsMap = useMemo(() => {
    if (!groupByCompany) return null;
    const map = new Map<string, Job[]>();
    for (const job of tabJobs) {
      const list = map.get(job.company);
      if (list) {
        list.push(job);
      } else {
        map.set(job.company, [job]);
      }
    }
    return map;
  }, [tabJobs, groupByCompany]);

  const flattenedItems = useMemo(() => {
    if (!groupByCompany) return tabJobs.map(job => ({ type: 'job', job }));
    const items: any[] = [];
    const companies = Array.from(new Set(tabJobs.map(j => j.company)));
    companies.forEach(company => {
      items.push({ type: 'header', company });
    if (!groupByCompany || !companyJobsMap) return tabJobs.map(job => ({ type: 'job' as const, job }));
    const items: ({ type: 'header'; company: string; count: number } | { type: 'job'; job: Job })[] = [];
    companyJobsMap.forEach((cJobs, company) => {
      items.push({ type: 'header', company, count: cJobs.length });
      if (expandedCompanies[company] ?? true) {
        items.push(...tabJobs.filter(j => j.company === company).map(job => ({ type: 'job', job })));
        for (const job of cJobs) {
          items.push({ type: 'job', job });
        }
      }
    });
    return items;
  }, [tabJobs, groupByCompany, expandedCompanies]);
  }, [tabJobs, groupByCompany, expandedCompanies, companyJobsMap]);

  const parentRef = useRef<HTMLDivElement>(null);
  const rowVirtualizer = useVirtualizer({
    count: flattenedItems.length,
    getScrollElement: () => parentRef.current,
    estimateSize: (i) => flattenedItems[i].type === 'header' ? 45 : 72,
    overscan: 10,
  });

  const showStatusBadge = activeTab === "ALL" || activeTab === "EVALUATED" || activeTab === "DISCARDED"

  return (
    <div className="flex flex-col h-full relative">


      {/* 5-Level Funnel Strip */}
      <div className="mb-5 bg-card/60 border border-border/80 rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-3 shadow-xs">
        <div className="flex items-center gap-3">
          <span className="text-xs font-semibold text-foreground flex items-center gap-1.5 uppercase tracking-wider">
            <Filter className="w-3.5 h-3.5 text-primary" /> Filter Pipeline Funnel
      {/* Top Bar: Search on left, Funnel pills on right + View Options */}
      <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3 mb-3">
        {/* Search Input */}
        <div className="relative max-w-xl w-full flex items-center bg-secondary/40 rounded-lg border border-border">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <input
            type="text"
            placeholder="Filter by company or role..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full bg-transparent border-0 rounded-lg pl-10 pr-20 py-2 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-primary transition-colors placeholder:text-muted-foreground"
          />
          <span className="absolute right-3 text-xs font-mono text-muted-foreground">
            {tabJobs.length}/{jobs.length}
          </span>
          <div className="flex items-center gap-2 text-xs">
            <span className="text-xs font-medium bg-primary/10 text-primary px-2.5 py-0.5 rounded-md">
              <span className="tabular-nums font-bold">{tabCounts.INBOX}</span> in inbox
            </span>
            <span className="text-xs font-medium bg-secondary text-muted-foreground px-2.5 py-0.5 rounded-md">
              <span className="tabular-nums font-bold">{tabCounts.ALL}</span> tracked
            </span>
          </div>
        </div>

        {/* Funnel pills on the top right + View Options */}
        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
          {/* L1: Ingested Candidates */}
          <button
            onClick={() => { setActiveTab("INBOX"); setSearchQuery(""); }}
            className={`px-2.5 py-1 rounded-lg border flex items-center gap-1.5 text-xs transition-all cursor-pointer ${
            className={`px-2.5 py-1.5 rounded-lg border flex items-center gap-1.5 text-xs transition-all cursor-pointer ${
              activeTab === "INBOX" ? "bg-primary/15 border-primary/40 text-primary font-semibold shadow-xs" : "bg-secondary/60 border-border hover:bg-accent text-foreground"
            }`}
            title="Level 1 Title Match: Ingested roles ready for review or evaluation"
          >
            <span className="w-2 h-2 rounded-full bg-status-new shrink-0" />
            <span className="text-[11px] uppercase font-mono text-muted-foreground">L1 Candidates</span>
            <span className="font-bold tabular-nums">{tabCounts.INBOX}</span>
          </button>

          <span className="text-muted-foreground/40 font-mono text-[11px] hidden sm:inline">&rarr;</span>

          {/* L2/L4: Dealbreakers & Expired */}
          <button
            onClick={() => { setActiveTab("DISCARDED"); setSearchQuery(""); }}
            className={`px-2.5 py-1 rounded-lg border flex items-center gap-1.5 text-xs transition-all cursor-pointer ${
            className={`px-2.5 py-1.5 rounded-lg border flex items-center gap-1.5 text-xs transition-all cursor-pointer ${
              activeTab === "DISCARDED" && !searchQuery ? "bg-destructive/15 border-destructive/40 text-destructive font-semibold shadow-xs" : "bg-secondary/60 border-border hover:bg-accent text-muted-foreground"
            }`}
            title="Levels 2 & 4: Dealbreakers, non-target content, or closed/expired postings"
          >
            <span className="w-2 h-2 rounded-full bg-status-rejected shrink-0" />
            <span className="text-[11px] uppercase font-mono">L2/L4 Filtered</span>
            <span className="font-bold tabular-nums text-foreground">{jobs.filter(j => j.status === 'IGNORED' && !((j.match_reason || '').toLowerCase().includes('duplicate'))).length}</span>
          </button>

          <span className="text-muted-foreground/40 font-mono text-[11px] hidden sm:inline">&rarr;</span>

          {/* L3: SimHash Dedup */}
          <button
            onClick={() => { setActiveTab("DISCARDED"); setSearchQuery("duplicate"); }}
            className={`px-2.5 py-1 rounded-lg border flex items-center gap-1.5 text-xs transition-all cursor-pointer ${
            className={`px-2.5 py-1.5 rounded-lg border flex items-center gap-1.5 text-xs transition-all cursor-pointer ${
              activeTab === "DISCARDED" && searchQuery === "duplicate" ? "bg-accent border-primary/40 text-foreground font-semibold shadow-xs" : "bg-secondary/60 border-border hover:bg-accent text-muted-foreground"
            }`}
            title="Level 3 SimHash: Cross-listing & repost duplicates with Hamming distance <= 5"
          >
            <span className="w-2 h-2 rounded-full bg-muted-foreground shrink-0" />
            <span className="text-[11px] uppercase font-mono">L3 Deduped</span>
            <span className="font-bold tabular-nums text-foreground">{jobs.filter(j => j.status === 'IGNORED' && (j.match_reason || '').toLowerCase().includes('duplicate')).length}</span>
          </button>

          <span className="text-muted-foreground/40 font-mono text-[11px] hidden sm:inline">&rarr;</span>

          {/* L5: AI Evaluated */}
          <button
            onClick={() => { setActiveTab("EVALUATED"); setSearchQuery(""); }}
            className={`px-2.5 py-1 rounded-lg border flex items-center gap-1.5 text-xs transition-all cursor-pointer ${
            className={`px-2.5 py-1.5 rounded-lg border flex items-center gap-1.5 text-xs transition-all cursor-pointer ${
              activeTab === "EVALUATED" ? "bg-primary/15 border-primary/40 text-primary font-semibold shadow-xs" : "bg-secondary/60 border-border hover:bg-accent text-foreground"
            }`}
            title="Level 5 AI Gated: Evaluated and scored by Gemini"
          >
            <Sparkles className="w-3.5 h-3.5 text-primary shrink-0" />
            <span className="text-[11px] uppercase font-mono text-muted-foreground">L5 Evaluated</span>
            <span className="font-bold tabular-nums text-primary">{tabCounts.EVALUATED}</span>
          </button>
        </div>
      </div>

      {/* Filter & Search Bar */}
      <div className="flex flex-col gap-4 mb-4">
        {/* Search & Action Bar */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="relative max-w-2xl w-full flex items-center bg-secondary/30 rounded-md border border-border">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <input
              type="text"
              placeholder="Filter by company or role..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full bg-transparent border-0 rounded-md pl-10 pr-16 py-2 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-primary transition-colors placeholder:text-muted-foreground"
            />
            <span className="absolute right-4 text-xs font-mono text-muted-foreground">
              {tabJobs.length}/{jobs.length}
            </span>
          </div>

          <div className="flex items-center gap-3">
            
            <div className="relative" ref={filtersRef}>
              <button
                onClick={() => setShowFilters(!showFilters)}
                className={`flex items-center gap-2 px-4 py-2 rounded-md text-xs font-semibold border transition-colors ${showFilters ? 'bg-accent text-foreground border-border' : 'bg-secondary text-muted-foreground border-border hover:bg-accent'}`}
              >
                <Filter className="w-3.5 h-3.5" /> View Options
              </button>
              {showFilters && (
                <div className="absolute top-full right-0 mt-2 w-[300px] bg-popover border border-border rounded-md shadow-lg p-5 z-50 flex flex-col gap-5">
                  <div className="flex items-center justify-between gap-4 text-sm text-foreground">
                    <span className="font-medium whitespace-nowrap w-16">Group By</span>
                    <select
                      value={groupByCompany.toString()}
                      onChange={(e) => setGroupByCompany(e.target.value === "true")}
                      className="bg-secondary border border-border rounded-md px-3 py-1.5 text-xs text-foreground focus:outline-none w-full"
                    >
                      <option value="false">None</option>
                      <option value="true">Company</option>
                    </select>
                  </div>
                  <div className="flex items-center justify-between gap-4 text-sm text-foreground">
                    <span className="font-medium whitespace-nowrap w-16">Sort By</span>
                    <select
                      value={`${sortBy}-${sortOrder}`}
                      onChange={(e) => {
                        const [s, o] = e.target.value.split("-")
                        setSortBy(s as any)
                        setSortOrder(o as any)
                      }}
                      className="bg-secondary border border-border rounded-md px-3 py-1.5 text-xs text-foreground focus:outline-none w-full"
                    >
                      <option value="priority-desc">Priority (High &rarr; Low)</option>
                      <option value="priority-asc">Priority (Low &rarr; High)</option>
                      <option value="date-desc">Newest First</option>
                      <option value="date-asc">Oldest First</option>
                    </select>
                  </div>
          {/* View Options */}
          <div className="relative" ref={filtersRef}>
            <button
              onClick={() => setShowFilters(!showFilters)}
              className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${showFilters ? 'bg-accent text-foreground border-border' : 'bg-secondary text-muted-foreground border-border hover:bg-accent hover:text-foreground'}`}
            >
              <Filter className="w-3.5 h-3.5" /> View Options
            </button>
            {showFilters && (
              <div className="absolute top-full right-0 mt-2 w-[300px] bg-popover border border-border rounded-md shadow-lg p-5 z-50 flex flex-col gap-5">
                <div className="flex items-center justify-between gap-4 text-sm text-foreground">
                  <span className="font-medium whitespace-nowrap w-16">Group By</span>
                  <select
                    value={groupByCompany.toString()}
                    onChange={(e) => setGroupByCompany(e.target.value === "true")}
                    className="bg-secondary border border-border rounded-md px-3 py-1.5 text-xs text-foreground focus:outline-none w-full"
                  >
                    <option value="false">None</option>
                    <option value="true">Company</option>
                  </select>
                </div>
              )}
            </div>

                <div className="flex items-center justify-between gap-4 text-sm text-foreground">
                  <span className="font-medium whitespace-nowrap w-16">Sort By</span>
                  <select
                    value={`${sortBy}-${sortOrder}`}
                    onChange={(e) => {
                      const [s, o] = e.target.value.split("-")
                      setSortBy(s as any)
                      setSortOrder(o as any)
                    }}
                    className="bg-secondary border border-border rounded-md px-3 py-1.5 text-xs text-foreground focus:outline-none w-full"
                  >
                    <option value="priority-desc">Priority (High &rarr; Low)</option>
                    <option value="priority-asc">Priority (Low &rarr; High)</option>
                    <option value="date-desc">Newest First</option>
                    <option value="date-asc">Oldest First</option>
                  </select>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

        {/* Pipeline Filter Chips */}
        <div className="flex items-center gap-2 overflow-x-auto custom-scrollbar pb-1 mt-1" style={{ WebkitMaskImage: "linear-gradient(to right, black 95%, transparent 100%)", maskImage: "linear-gradient(to right, black 95%, transparent 100%)" }}>
          <div className="flex items-center gap-1.5 border-r border-border pr-3">
            {["24h", "3d", "7d"].map(f => {
      {/* Pipeline Filter Chips */}
      <div className="flex items-center gap-2 overflow-x-auto custom-scrollbar pb-1 mb-2" style={{ WebkitMaskImage: "linear-gradient(to right, black 95%, transparent 100%)", maskImage: "linear-gradient(to right, black 95%, transparent 100%)" }}>
        <div className="flex items-center gap-1.5 border-r border-border pr-3">
          {["24h", "3d", "7d"].map(f => {
            const isActive = timeFilter === f;
            return (
              <button
                key={f}
                role="switch"
                aria-checked={isActive}
                onClick={() => setTimeFilter(isActive ? null : f)}
                className={`px-3 py-1 rounded-full text-xs font-medium border transition-colors ${isActive ? 'bg-primary/20 text-primary border-primary/30' : 'bg-transparent text-muted-foreground border-border hover:bg-accent'}`}
                className={`px-3 py-1 rounded-full text-xs font-medium border transition-colors cursor-pointer ${isActive ? 'bg-primary/20 text-primary border-primary/30' : 'bg-transparent text-muted-foreground border-border hover:bg-accent'}`}
              >
                {f}
              </button>
            );
          })}
          </div>
          <div className="flex items-center gap-1.5 border-r border-border px-3">
            {["Intern", "Junior", "Mid", "Senior", "Lead"].map(f => {
        </div>
        <div className="flex items-center gap-1.5 border-r border-border px-3">
          {["Intern", "Junior", "Mid", "Senior", "Lead"].map(f => {
            const isActive = levelFilter === f;
            return (
              <button
                key={f}
                role="switch"
                aria-checked={isActive}
                onClick={() => setLevelFilter(isActive ? null : f)}
                className={`px-3 py-1 rounded-full text-xs font-medium border transition-colors ${isActive ? 'bg-primary/20 text-primary border-primary/30' : 'bg-transparent text-muted-foreground border-border hover:bg-accent'}`}
                className={`px-3 py-1 rounded-full text-xs font-medium border transition-colors cursor-pointer ${isActive ? 'bg-primary/20 text-primary border-primary/30' : 'bg-transparent text-muted-foreground border-border hover:bg-accent'}`}
              >
                {f}
              </button>
            );
          })}
          </div>
          <div className="flex items-center gap-1.5 pl-3">
            {["Remote", "On-site"].map(f => {
        </div>
        <div className="flex items-center gap-1.5 pl-3">
          {["Remote", "On-site"].map(f => {
            const isActive = locationFilter === f;
            return (
              <button
                key={f}
                role="switch"
                aria-checked={isActive}
                onClick={() => setLocationFilter(isActive ? null : f)}
                className={`px-3 py-1 rounded-full text-xs font-medium border transition-colors ${isActive ? 'bg-primary/20 text-primary border-primary/30' : 'bg-transparent text-muted-foreground border-border hover:bg-accent'}`}
                className={`px-3 py-1 rounded-full text-xs font-medium border transition-colors cursor-pointer ${isActive ? 'bg-primary/20 text-primary border-primary/30' : 'bg-transparent text-muted-foreground border-border hover:bg-accent'}`}
              >
                {f}
              </button>
            );
          })}
          </div>
        </div>
      </div>

      {/* Status Tabs & Selection Toggle */}
      <div className="flex items-center justify-between border-b border-border mb-4 mt-4 gap-2">
        <div className="flex items-center gap-1 overflow-x-auto custom-scrollbar -mb-px">
          {TABS.map(t => (
            <button
              key={t.id}
              onClick={() => setActiveTab(t.id)}
              className={`flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 whitespace-nowrap transition-colors ${activeTab === t.id ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}`}
            >
              {t.label}
              <span className={`text-xs rounded-full px-1.5 py-0.5 ${activeTab === t.id ? 'bg-primary/15 text-primary' : 'bg-muted text-muted-foreground'}`}>
                {tabCounts[t.id]}
              </span>
            </button>
          ))}
        </div>
        {tabJobs.length > 0 && (
          <div className="flex items-center gap-2 pb-1 shrink-0">
            <button
              onClick={() => {
                const tabIds = tabJobs.map(j => j.id)
                const allTabSelected = tabIds.every(id => selectedIds.includes(id))
                if (allTabSelected) {
                  setSelectedIds(prev => prev.filter(id => !tabIds.includes(id)))
                } else {
                  setSelectedIds(prev => Array.from(new Set([...prev, ...tabIds])))
                }
              }}
              className="text-xs text-muted-foreground hover:text-foreground font-medium px-2.5 py-1 rounded hover:bg-accent transition-colors border border-border"
            >
              {tabJobs.every(j => selectedIds.includes(j.id)) ? "Deselect Tab" : `Select Tab (${tabJobs.length})`}
            </button>
          </div>
        )}
      </div>


      {/* List */}
      <div ref={parentRef} className={`custom-scrollbar bg-card rounded-lg border border-border ${tabJobs.length === 0 ? 'shrink-0' : 'flex-1 overflow-y-auto relative'}`}>
        {tabJobs.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 py-16 text-center px-6 h-full">
            <Inbox className="w-8 h-8 text-muted-foreground/50 mb-2" />
            
            {(searchQuery || timeFilter || levelFilter || locationFilter) ? (
              <>
                <p className="text-base font-semibold text-foreground">No matches found</p>
                <p className="text-sm text-muted-foreground max-w-sm mb-4">
                  We couldn't find any jobs matching your current search and filters.
                </p>
                <button 
                  onClick={() => {
                    setSearchQuery("");
                    setTimeFilter(null);
                    setLevelFilter(null);
                    setLocationFilter(null);
                  }}
                  className="px-4 py-2 bg-secondary text-foreground text-sm font-medium rounded-md hover:bg-accent transition-colors"
                >
                  Clear all filters
                </button>
              </>
            ) : (
              <>
                <p className="text-base font-semibold text-foreground">Your pipeline is empty</p>
                <p className="text-sm text-muted-foreground max-w-sm">{TAB_EMPTY[activeTab]}</p>

              </>
            )}
          </div>
        ) : (
          <div
            style={{
              height: `${rowVirtualizer.getTotalSize()}px`,
              width: '100%',
              position: 'relative',
            }}
          >
            {rowVirtualizer.getVirtualItems().map((virtualRow) => {
              const item = flattenedItems[virtualRow.index];
              if (item.type === 'header') {
                const company = item.company;
                const companyJobs = tabJobs.filter(j => j.company === company);
                const count = item.count;
                const isExpanded = expandedCompanies[company] ?? true;
                return (
                  <div 
                    key={`header-${company}`}
                    ref={rowVirtualizer.measureElement}
                    data-index={virtualRow.index}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      transform: `translateY(${virtualRow.start}px)`,
                    }}
                    className="border-b border-border bg-card z-10"
                  >
                    <button
                      onClick={() => toggleCompany(company)}
                      className="w-full flex items-center justify-between px-4 py-2.5 hover:bg-accent/40 transition-colors"
                      className="w-full flex items-center justify-between px-4 py-2.5 hover:bg-accent/40 transition-colors cursor-pointer"
                    >
                      <span className="font-semibold text-sm text-foreground truncate">{company}</span>
                      <div className="flex items-center gap-2.5 min-w-0">
                        <CompanyLogo name={company} className="w-6 h-6 rounded shrink-0 shadow-sm border border-border" />
                        <span className="font-semibold text-sm text-foreground truncate">{company}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <Badge className="bg-status-new/15 text-status-new hover:bg-status-new/25">{companyJobs.length}</Badge>
                        <Badge className="bg-status-new/15 text-status-new hover:bg-status-new/25">{count}</Badge>
                        {isExpanded ? <ChevronUp className="w-4 h-4 text-muted-foreground" /> : <ChevronDown className="w-4 h-4 text-muted-foreground" />}
                      </div>
                    </button>
                  </div>
                );
              }
              return renderJobRow(item.job, showStatusBadge, virtualRow);
            })}
          </div>
        )}
      </div>

      {/* Modal Overlay */}
      {selectedJob && (
        <JobModal
          key={selectedJob.id}
          job={selectedJob}
          onClose={() => setSelectedJob(null)}
          onUpdate={(updatedJob) => {
            setJobs(jobs.map(j => j.id === updatedJob.id ? updatedJob : j))
            setSelectedJob(updatedJob)
          }}
          onDelete={handleDeleteJob}
        />
      )}

      <ConfirmDialog
        open={confirmClearOpen}
        danger
        title="Clear all jobs?"
        message={`This permanently deletes all ${jobs.length} jobs from the database. This cannot be undone.`}
        confirmLabel="Delete All"
        onConfirm={handleClearAll}
        onCancel={() => setConfirmClearOpen(false)}
      />

      <ConfirmDialog
        open={confirmBulkDelete}
        danger
        title={`Delete ${selectedIds.length} selected job${selectedIds.length > 1 ? "s" : ""}?`}
        message="The selected jobs will be permanently removed."
        confirmLabel="Delete"
        onConfirm={bulkDelete}
        onCancel={() => setConfirmBulkDelete(false)}
      />

      {/* Bulk action bar */}
      {selectedIds.length > 0 && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[80] flex items-center gap-2 bg-popover border border-border rounded-full shadow-lg px-3 py-2 animate-in slide-in-from-bottom-4 fade-in duration-200">
          <span className="text-xs font-semibold text-foreground px-2">{selectedIds.length} selected</span>
          <div className="w-px h-5 bg-border" />
          <button
            onClick={bulkEvaluate}
            disabled={evaluating}
            className="px-3.5 py-1.5 rounded-full text-xs font-semibold bg-primary text-primary-foreground hover:bg-primary/90 flex items-center gap-1.5 shadow-sm transition-colors disabled:opacity-50"
            title="Evaluate selected jobs against your resume using AI"
          >
            <Sparkles className="w-3.5 h-3.5" />
            {evaluating ? "Evaluating..." : "Evaluate with AI"}
          </button>
          <div className="w-px h-5 bg-border" />
          <div className="flex items-center gap-1 overflow-x-auto max-w-[50vw] custom-scrollbar">
            {[
              { label: "Inbox", status: "NEW" },
              { label: "Applied", status: "APPLIED" },
              { label: "Responded", status: "RESPONDED" },
              { label: "Interview", status: "INTERVIEW" },
              { label: "Offer", status: "OFFER" },
              { label: "Hired", status: "HIRED" },
              { label: "Rejected", status: "REJECTED" },
              { label: "Discard", status: "DISCARDED" },
              { label: "Skip", status: "SKIP" },
            ].map(a => (
              <button
                key={a.status}
                onClick={() => bulkSetStatus(a.status)}
                className="px-2.5 py-1 rounded-full text-xs font-medium text-foreground hover:bg-accent transition-colors whitespace-nowrap"
              >
                {a.label}
              </button>
            ))}
          </div>
          <button
            onClick={() => setConfirmBulkDelete(true)}
            className="px-3 py-1.5 rounded-full text-xs font-medium text-destructive hover:bg-destructive/10 transition-colors flex items-center gap-1"
          >
            <Trash2 className="w-3.5 h-3.5" /> Delete
          </button>
          <button
            onClick={() => setSelectedIds([])}
            className="p-1.5 rounded-full text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
            title="Clear selection"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
    </div>
  )
}
