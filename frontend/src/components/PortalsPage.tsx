import { useState, useEffect } from "react"
import { api } from "@/lib/api"
import { Skeleton } from "@/components/ui/skeleton"
import { Button } from "@/components/ui/button"
import { useToast } from "./Toast"
import { RefreshCw, Database, Activity, ToggleLeft, ToggleRight, CheckCircle2, AlertCircle, XCircle } from "lucide-react"

export function PortalsPage() {
  const { toast } = useToast()
  const [portals, setPortals] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [healthChecking, setHealthChecking] = useState(false)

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
      setPortals(portals.map(p => p.company === company ? { ...p, is_active: res.data.is_active } : p))
      toast(`${company} has been ${res.data.is_active ? 'enabled' : 'disabled'}.`, "success")
    } catch (e) {
      toast("Failed to toggle provider.", "error")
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

  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'LIVE': return <span className="bg-emerald-500/10 text-emerald-500 text-xs px-2 py-0.5 rounded-full font-medium">Live</span>
      case 'EMPTY': return <span className="bg-amber-500/10 text-amber-500 text-xs px-2 py-0.5 rounded-full font-medium">Live (Empty)</span>
      case 'ERROR': return <span className="bg-rose-500/10 text-rose-500 text-xs px-2 py-0.5 rounded-full font-medium">Error</span>
      default: return <span className="bg-muted text-muted-foreground text-xs px-2 py-0.5 rounded-full font-medium">Unknown</span>
    }
  }

  return (
    <div className="max-w-6xl mx-auto space-y-8 animate-in fade-in duration-500">
      <div className="flex items-start justify-between">
        <div>
          <div className="flex items-center gap-3 mb-2">
            <div className="p-2.5 bg-primary/10 text-primary rounded-xl">
              <Database className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-3xl font-display font-bold text-foreground tracking-tight">Portals</h1>
              <p className="text-muted-foreground mt-1">The companies career-ops watches for new roles.</p>
            </div>
          </div>
          <p className="text-sm text-muted-foreground mt-4 max-w-2xl">
            Run a health check to catch company boards that have quietly broken — a broken link means that company silently disappears from every future scan.
          </p>
        </div>
        
        <Button 
          onClick={handleHealthCheck} 
          disabled={healthChecking}
          className="bg-primary hover:bg-primary/90 text-primary-foreground gap-2"
        >
          {healthChecking ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Activity className="w-4 h-4" />}
          Check portal health
        </Button>
      </div>

      <div className="bg-card border border-border rounded-xl shadow-sm overflow-hidden">
        {loading ? (
          <div className="p-6 space-y-4">
            {[1, 2, 3, 4, 5].map(i => <Skeleton key={i} className="h-16 w-full rounded-lg" />)}
          </div>
        ) : (
          <div className="divide-y divide-border">
            {portals.map(p => (
              <div key={p.company} className={`p-4 flex items-center justify-between transition-colors hover:bg-accent/5 ${!p.is_active && 'opacity-60 grayscale'}`}>
                <div className="flex items-center gap-4">
                  <button onClick={() => handleToggle(p.company)} className="text-muted-foreground hover:text-primary transition-colors">
                    {p.is_active ? <ToggleRight className="w-8 h-8 text-primary" /> : <ToggleLeft className="w-8 h-8" />}
                  </button>
                  <div>
                    <h3 className="font-semibold text-foreground flex items-center gap-2">
                      {p.company}
                      {getStatusBadge(p.health_status)}
                    </h3>
                    <div className="text-xs text-muted-foreground mt-1 flex items-center gap-2">
                      <span className="font-mono bg-muted px-1.5 rounded text-xs">{p.provider}</span>
                      {p.domain !== 'unknown' && <span>• {p.domain}</span>}
                    </div>
                  </div>
                </div>
                
                <div className="flex flex-col items-end text-right">
                  <div className="flex items-center gap-2 mb-1">
                    <span className="text-sm font-medium text-foreground">
                      {p.health_status === 'UNKNOWN' ? 'Never checked' : p.health_status === 'ERROR' ? 'Needs attention' : 'Healthy'}
                    </span>
                    {getStatusIcon(p.health_status)}
                  </div>
                  {p.health_message && p.health_status === 'ERROR' && (
                    <p className="text-xs text-rose-500 max-w-[200px] truncate" title={p.health_message}>
                      {p.health_message}
                    </p>
                  )}
                  {p.last_checked && (
                    <p className="text-xs text-muted-foreground">
                      Last checked: {new Date(p.last_checked).toLocaleDateString()}
                    </p>
                  )}
                </div>
              </div>
            ))}
            
            {portals.length === 0 && (
              <div className="p-12 text-center text-muted-foreground">
                <Database className="w-12 h-12 mx-auto mb-4 opacity-20" />
                <p>No portals found in providers.json.</p>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
