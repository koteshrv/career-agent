import { useState, useEffect, useMemo, useRef } from "react"
import { api } from "@/lib/api"
import { Skeleton } from "@/components/ui/skeleton"
import { Button } from "@/components/ui/button"
import { useToast } from "./Toast"
import { useTasks } from "@/lib/useTasks"
import { CompanyLogo } from "./CompanyLogo"
import { RefreshCw, Database, Activity, CheckCircle2, AlertCircle, XCircle, Minus, Check } from "lucide-react"


const DOMAIN_LABELS: Record<string, string> = {
  "ai-ml": "AI / ML",
  "voice-conversational-ai": "Voice & Conversational AI",
  "dev-tools-infra": "Dev Tools & Infra",
  "customer-engagement": "Customer Engagement",
  "automation-agentic": "Automation & Agentic",
  "fintech-payments": "Fintech & Payments",
  "banking-finance": "Banking & Finance",
  "it-services": "IT Services",
  "big-tech": "Big Tech",
  "ecommerce-retail": "E-commerce & Retail",
  "automotive-industrial": "Automotive & Industrial",
  "enterprise-saas": "Enterprise SaaS",
  "gaming": "Gaming",
  "security": "Security",
  "telecom": "Telecom",
  "other": "Other",
}
const domainLabel = (d: string) => DOMAIN_LABELS[d] || d.replace(/-/g, " ").replace(/\b\w/g, c => c.toUpperCase())

export function PortalsPage() {
  const { toast } = useToast()
  const [portals, setPortals] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [healthChecking, setHealthChecking] = useState(false)
  const { activeTasks } = useTasks()
  const healthTask = activeTasks.find(t => t.title === "Portal Health Check")
  const prevHealthTask = useRef<typeof healthTask>(undefined)
  // description looks like "Checking Stripe..."
  const currentCheckingCompany = healthTask?.description.match(/Checking (.+)\.\.\./)?.[1]

  const fetchPortals = async () => {
    setLoading(true)
    try {
      const res = await api.get("/api/portals")
      setPortals(res.data)
    } catch (e) {
      console.error(e)
    }
    setLoading(false)
  }

  useEffect(() => {
    fetchPortals()
  }, [])

  // Auto-refresh portals when health check task finishes
  useEffect(() => {
    if (prevHealthTask.current && !healthTask) {
      fetchPortals()
    }
    prevHealthTask.current = healthTask
  }, [healthTask])


  const groupedByDomain = useMemo(() => {
    const groups: Record<string, any[]> = {}
    for (const p of portals) {
      (groups[p.domain] ||= []).push(p)
    }
    return Object.entries(groups).sort(([a], [b]) => domainLabel(a).localeCompare(domainLabel(b)))
  }, [portals])

  const handleHealthCheck = async () => {
    setHealthChecking(true)
    try {
      await api.post("/api/portals/health")
      toast("Health check started. Run History will track progress.", "success")
    } catch (e) {
      console.error(e)
      toast("Failed to start health check.", "error")
    }
    setHealthChecking(false)
  }

  const handleToggle = async (company: string) => {
    try {
      const res = await api.post("/api/portals/toggle", { company })
      const activeList = res.data.active || []
      setPortals(portals.map(p => ({ ...p, is_active: activeList.includes(p.company) })))
    } catch (e) {
      toast("Failed to toggle provider.", "error")
    }
  }

  const toggleDomain = async (domainPortals: any[]) => {
    const names = domainPortals.map(p => p.company)
    const selectedCount = names.filter(n => portals.find(p => p.company === n)?.is_active).length
    const targetState = selectedCount < names.length
    
    try {
      const res = await api.post("/api/portals/toggle", { companies: names, target_state: targetState })
      const activeList = res.data.active || []
      setPortals(portals.map(p => ({ ...p, is_active: activeList.includes(p.company) })))
      toast(`${domainLabel(domainPortals[0].domain)} companies ${targetState ? 'enabled' : 'disabled'}.`, "success")
    } catch (e) {
      toast("Failed to toggle domain.", "error")
    }
  }

  const toggleAll = async () => {
    const allActive = portals.every(p => p.is_active)
    const names = portals.map(p => p.company)
    
    try {
      const res = await api.post("/api/portals/toggle", { companies: names, target_state: !allActive })
      const activeList = res.data.active || []
      setPortals(portals.map(p => ({ ...p, is_active: activeList.includes(p.company) })))
      toast(`All companies ${!allActive ? 'enabled' : 'disabled'}.`, "success")
    } catch (e) {
      toast("Failed to toggle all.", "error")
    }
  }

  const getStatusIcon = (status: string) => {
    switch (status) {
      case 'LIVE': return <CheckCircle2 className="w-4 h-4 text-emerald-500" />
      case 'EMPTY': return <AlertCircle className="w-4 h-4 text-amber-500" />
      case 'ERROR': return <XCircle className="w-4 h-4 text-rose-500" />
      default: return <div className="w-4 h-4 rounded-full border-2 border-muted-foreground/30 border-dashed" />
    }
  }


  return (
    <div className="max-w-6xl mx-auto space-y-8 animate-in fade-in duration-500">
      <div className="flex items-start justify-between">
        <div>
          <p className="text-sm text-muted-foreground max-w-2xl">
            Select which companies you want to actively sync via API. You can also run health checks to identify broken career pages that might be silently failing.
          </p>
        </div>
        
        <Button 
          onClick={handleHealthCheck} 
          disabled={healthChecking || !!healthTask || portals.filter(p => p.is_active).length === 0}
          className="bg-primary hover:bg-primary/90 text-primary-foreground gap-2"
          title={portals.filter(p => p.is_active).length === 0 ? "Select at least one company to check" : ""}
        >
          {(healthChecking || !!healthTask) ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Activity className="w-4 h-4" />}
          {healthTask ? 'Checking Health...' : 'Check portal health'}
        </Button>
      </div>

      <div className="bg-card border border-border rounded-xl shadow-sm overflow-hidden">
        {loading ? (
          <div className="space-y-4">
            {[1, 2, 3, 4, 5].map(i => <Skeleton key={i} className="h-16 w-full rounded-lg" />)}
          </div>
        ) : (
          <>
          <div className="p-4 border-b border-border flex items-center justify-between bg-muted/10">
            <span className="text-sm font-medium text-muted-foreground">{portals.filter(p => p.is_active).length} companies selected</span>
          </div>
          <div className="p-4 space-y-6">
            
            <button
              onClick={toggleAll}
              className={`w-full flex items-center gap-3 px-4 py-3 rounded-lg text-sm font-medium transition-colors border ${portals.every(p => p.is_active) ? "text-primary bg-primary/10 border-primary/20" : "text-muted-foreground hover:bg-accent border-transparent"}`}
            >
              <span className={`w-4 h-4 rounded-sm border flex items-center justify-center ${portals.every(p => p.is_active) ? "bg-primary border-primary" : "border-border"}`}>
                {portals.every(p => p.is_active) && <Check className="w-3 h-3 text-primary-foreground" />}
              </span>
              All (sync everything)
            </button>

            {groupedByDomain.map(([domain, domainPortals]) => {
              const selectedCount = domainPortals.filter(p => p.is_active).length
              const domainState = selectedCount === 0 ? "none" : selectedCount === domainPortals.length ? "all" : "some"
              return (
                <div key={domain} className="mb-4 last:mb-0">
                  <button
                    onClick={() => toggleDomain(domainPortals)}
                    className="w-full flex items-center gap-2 px-2 py-2 rounded text-sm font-semibold text-foreground hover:bg-accent transition-colors"
                  >
                    <span className={`w-4 h-4 rounded-sm border flex items-center justify-center shrink-0 ${domainState !== "none" ? "bg-primary border-primary" : "border-border"}`}>
                      {domainState === "all" && <Check className="w-3 h-3 text-primary-foreground" />}
                      {domainState === "some" && <Minus className="w-3 h-3 text-primary-foreground" />}
                    </span>
                    {domainLabel(domain)}
                    <span className="text-muted-foreground font-normal ml-auto">{selectedCount}/{domainPortals.length}</span>
                  </button>
                  
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-0.5 pl-1 mt-1">
                    {domainPortals.map(p => (
                      <button
                        key={p.company}
                        onClick={() => handleToggle(p.company)}
                        className={`flex items-center justify-between gap-2 px-3 py-2.5 rounded text-sm font-medium transition-colors hover:bg-accent ${p.is_active ? 'text-foreground' : 'text-muted-foreground'}`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className={`w-4 h-4 rounded-sm border flex items-center justify-center shrink-0 ${p.is_active ? "bg-primary border-primary" : "border-border"}`}>
                            {p.is_active && <Check className="w-3 h-3 text-primary-foreground" />}
                          </span>
                          <CompanyLogo name={p.company} className="w-6 h-6 rounded shrink-0 shadow-sm border border-border" />
                          <span className="truncate text-left">{p.company}</span>
                        </div>
                        
                        <div className="flex items-center gap-1.5 shrink-0" title={p.health_message || p.health_status}>
                          {p.company === currentCheckingCompany ? (
                            <RefreshCw className="w-4 h-4 animate-spin text-primary" />
                          ) : (
                            <>
                              {p.health_status !== 'UNKNOWN' && (
                                <span className="text-[10px] uppercase font-mono opacity-60 hidden xl:block">
                                  {p.health_status}
                                </span>
                              )}
                              {getStatusIcon(p.health_status)}
                            </>
                          )}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )
            })}
            
            {portals.length === 0 && (
              <div className="p-12 text-center text-muted-foreground">
                <Database className="w-12 h-12 mx-auto mb-4 opacity-20" />
                <p>No portals found in providers.json.</p>
              </div>
            )}
          </div>
          </>
        )}
      </div>
    </div>
  )
}
