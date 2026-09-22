// @ts-nocheck
import { useState, useEffect } from "react"
import { Link } from "react-router-dom"
import { api } from "@/lib/api"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { useToast } from "./Toast"
import { FileText, Trash2, X, Check, ShieldCheck, ShieldAlert, Lock } from "lucide-react"

// ── TOS / Privacy Warning Banner ──────────────────────────────────────────────
type TosLevel = "warn" | "ok" | "private" | "info"
function TosWarning({ level, text }: { level: TosLevel; text: string }) {
  const cfg = {
    warn:    { icon: <ShieldAlert className="w-3.5 h-3.5 shrink-0 mt-0.5" />, bg: "bg-status-applied/10 border-status-applied/20", txt: "text-status-applied", prefix: "Data Privacy" },
    ok:      { icon: <ShieldCheck className="w-3.5 h-3.5 shrink-0 mt-0.5" />, bg: "bg-status-interviewing/10 border-status-interviewing/20", txt: "text-status-interviewing", prefix: "Privacy Safe" },
    private: { icon: <Lock className="w-3.5 h-3.5 shrink-0 mt-0.5" />, bg: "bg-primary/10 border-primary/20", txt: "text-primary", prefix: "Fully Private" },
    info:    { icon: <ShieldCheck className="w-3.5 h-3.5 shrink-0 mt-0.5" />, bg: "bg-secondary/60 border-border", txt: "text-foreground", prefix: "Billing & Credits" },
  }[level] || { icon: <ShieldCheck className="w-3.5 h-3.5 shrink-0 mt-0.5" />, bg: "bg-secondary/60 border-border", txt: "text-foreground", prefix: "Notice" }
  return (
    <div className={`p-2.5 border rounded-md ${cfg.bg}`}>
      <div className={`flex items-start gap-2 text-xs ${cfg.txt}`}>
        {cfg.icon}
        <div>
          <span className="font-semibold">{cfg.prefix} — </span>
          <span className="text-muted-foreground">{text}</span>
        </div>
      </div>
    </div>
  )
}


export function SettingsPage() {
  const { toast } = useToast()
  const [settings, setSettings] = useState<any>({
    telegram_chat_id: "",
    telegram_bot_token: "",
    telegram_alerts_enabled: true,
    healthcheck_ping_url: "",
    debug_logging_enabled: false,
    min_match_score: 50,
    ai_mode: "gemini",
    cerebras_api_key: "",
    cerebras_model: "llama3.1-8b",
    gemini_api_key: "",
    gemini_model: "gemini-2.5-flash",
    cron_schedule: "0 */4 * * *",
    trash_retention_days: 30,
    active_companies: ""
  })
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [resumeFile, setResumeFile] = useState<File | null>(null)
  const [resumeName, setResumeName] = useState("")
  const [uploading, setUploading] = useState(false)
  const [resumes, setResumes] = useState<string[]>([])
  const [newSkill, setNewSkill] = useState("")

  const handleAddSkill = async () => {
    if (!newSkill.trim()) return
    let current = []
    try {
      if (settings.extracted_keywords) {
        current = JSON.parse(settings.extracted_keywords)
      }
    } catch (e) {}
    if (!Array.isArray(current)) current = []
    if (current.includes(newSkill.trim())) {
      toast("Skill already exists", "error")
      return
    }
    const updatedKws = [...current, newSkill.trim()]
    const updatedSettings = { ...settings, extracted_keywords: JSON.stringify(updatedKws) }
    setSettings(updatedSettings)
    setNewSkill("")
  }

  const handleDeleteSkill = async (skillToDelete: string) => {
    let current = []
    try {
      if (settings.extracted_keywords) {
        current = JSON.parse(settings.extracted_keywords)
      }
    } catch (e) {}
    if (!Array.isArray(current)) current = []
    const updatedKws = current.filter((k: string) => k !== skillToDelete)
    const updatedSettings = { ...settings, extracted_keywords: JSON.stringify(updatedKws) }
    setSettings(updatedSettings)
  }
  const refreshResumes = () => {
    api.get("/api/resumes").then(res => setResumes(res.data.resumes || []))
  }

  useEffect(() => {
    api.get("/api/settings").then(res => {
      setSettings(res.data)
      setLoading(false)
    })
    refreshResumes()
    }, [])

  

  const handleCleanTrash = async () => {
    setCleaningTrash(true)
    try {
      const res = await api.delete("/api/jobs/trash/empty")
      toast(`Deleted ${res.data.deleted} items from trash`, "success")
    } catch {
      toast("Error emptying trash", "error")
    }
    setCleaningTrash(false)
    setConfirmTrash(false)
  }

  const handleDeleteResume = async (name: string) => {
    try {
      const res = await api.delete(`/api/resumes/${encodeURIComponent(name)}`)
      setResumes(res.data.resumes || [])
      toast(`Deleted ${name}`, "success")
    } catch {
      toast("Failed to delete resume", "error")
    }
  }

  const handleSave = async () => {
    setSaving(true)
    try {
      await api.put("/api/settings", settings)
      toast("Settings saved successfully!", "success")
    } catch (e) {
      toast("Error saving settings", "error")
    }
    setSaving(false)
  }

  const handleResumeUpload = async () => {
    if (!resumeFile) return
    setUploading(true)
    const formData = new FormData()
    formData.append("file", resumeFile)
    if (resumeName.trim()) formData.append("name", resumeName.trim())
    try {
      await api.post("/api/resumes/upload", formData, {
        headers: { "Content-Type": "multipart/form-data" }
      })
      toast("Resume uploaded! AI cover letters & tailored resumes are now enabled.", "success")
      setResumeFile(null)
      setResumeName("")
      refreshResumes()
    } catch (e) {
      toast("Error uploading resume. Use a .pdf or .tex file.", "error")
    }
    setUploading(false)
  }

  if (loading) return (
    <div className="max-w-4xl mx-auto space-y-4">
      <Skeleton className="h-14 rounded-lg" />
      <Skeleton className="h-96 rounded-lg" />
    </div>
  )
  const showSaveButton = true

  return (
    <div className="max-w-4xl mx-auto pb-16">

      {/* Sticky header: title + tabs + save */}
      <div className="sticky top-0 z-50 bg-background pt-6 pb-2">
        <div className="bg-card rounded-lg border border-border shadow-sm">
          <div className="p-6 pb-0">
            <div className="flex justify-between items-center pb-4">
              <div>
                <h2 className="text-lg font-semibold text-foreground">Application Settings</h2>
                <p className="text-xs text-muted-foreground">Configure your scraper, AI models, and preferences.</p>
              </div>
              {showSaveButton && (
                <Button onClick={handleSave} disabled={saving} className="bg-primary text-primary-foreground hover:opacity-90">
                  <Check className="w-4 h-4 mr-2" />
                  {saving ? "Saving..." : "Save Settings"}
                </Button>
              )}
            </div>
            
          </div>
        </div>
      </div>

      <div className="pt-6 space-y-6">

            <div className="bg-card rounded-lg border border-border p-6 space-y-4">
              <div>
                <h3 className="text-base font-semibold text-foreground mb-1">Syncing Schedule</h3>
                <p className="text-sm text-muted-foreground mb-4">Set how often the API Sync Engine runs automatically.</p>
                <label className="block text-sm font-medium text-muted-foreground mb-1">Cron Schedule</label>
                <input
                  type="text"
                  value={settings.cron_schedule || ""}
                  onChange={e => setSettings({...settings, cron_schedule: e.target.value})}
                  className="w-full bg-secondary border border-border rounded-md px-4 py-2 text-foreground focus:outline-none focus:ring-1 focus:ring-ring font-mono"
                  placeholder="0 2 * * *"
                />
              </div>
            </div>

          <div className="space-y-6">
            <div className="bg-card rounded-lg border border-border p-6 space-y-6">
              <div>
                <h3 className="text-base font-semibold text-foreground mb-1">Resume Configuration</h3>
                <p className="text-sm text-muted-foreground">Upload one or more resumes (.pdf or .tex). You can pick which one to use when generating a tailored resume or cover letter for a job.</p>
              </div>

              {resumes.length > 0 && (
                <div className="space-y-2">
                  {resumes.map(name => (
                    <div key={name} className="flex items-center justify-between bg-secondary border border-border rounded-md px-3 py-2">
                      <span className="flex items-center gap-2 text-sm text-foreground truncate">
                        <FileText className="w-4 h-4 text-primary shrink-0" />
                        <span className="truncate">{name}</span>
                      </span>
                      <button
                        onClick={() => handleDeleteResume(name)}
                        className="p-1.5 text-muted-foreground hover:text-destructive hover:bg-destructive/10 rounded-md transition-colors shrink-0"
                        title="Delete resume"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div className="space-y-3">
                <input
                  type="file"
                  accept=".pdf,.tex"
                  onChange={e => setResumeFile(e.target.files?.[0] || null)}
                  className="block w-full text-sm text-muted-foreground file:mr-4 file:py-2 file:px-4 file:rounded-full file:border-0 file:text-sm file:font-semibold file:bg-primary/10 file:text-primary hover:file:bg-primary/20 cursor-pointer"
                />
                <div className="flex items-center gap-3">
                  <input
                    type="text"
                    value={resumeName}
                    onChange={e => setResumeName(e.target.value)}
                    placeholder="Optional custom name (e.g. backend-resume)"
                    className="flex-1 bg-secondary border border-border rounded-md px-4 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                  />
                  <Button
                    onClick={handleResumeUpload}
                    disabled={!resumeFile || uploading}
                    className="bg-primary text-primary-foreground hover:opacity-90 shrink-0"
                  >
                    {uploading ? "Uploading..." : "Upload"}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">Leave the name blank to keep the original filename. The extension is added automatically.</p>
              </div>
            </div>

            <div className="bg-card rounded-lg border border-border p-6 space-y-4">
              <div>
                <h4 className="text-base font-semibold text-foreground mb-1">AI Generation Mode</h4>
                <p className="text-sm text-muted-foreground">Configure the models used for scoring and formatting.</p>
              </div>
              <div>
                <div className="relative">
                  <select
                    value={settings.ai_mode || localStorage.getItem("generation_mode") || "gemini"}
                    onChange={e => {
                      localStorage.setItem("generation_mode", e.target.value)
                      setSettings({...settings, ai_mode: e.target.value})
                    }}
                    className="w-full bg-secondary border border-border rounded-md px-4 py-2.5 pr-10 text-foreground appearance-none focus:outline-none focus:ring-1 focus:ring-ring cursor-pointer"
                  >
                    <optgroup label="Cloud Providers">
                      <option value="cerebras">Cerebras Cloud</option>
                      <option value="gemini">Google Gemini</option>
                      <option value="openai" disabled>OpenAI (Coming soon)</option>
                      <option value="anthropic" disabled>Anthropic Claude (Coming soon)</option>
                      <option value="grok" disabled>xAI Grok (Coming soon)</option>
                    </optgroup>
                    <optgroup label="Local CLIs (Zero Configuration)">
                      <option value="cli_agy">Antigravity CLI (agy)</option>
                      <option value="cli_claude">Claude Code (claude)</option>
                      <option value="cli_gemini">Gemini CLI (gemini)</option>
                      <option value="cli_copilot">GitHub Copilot CLI (copilot)</option>
                      <option value="cli_opencode">OpenCode (opencode)</option>
                      <option value="cli_grok">Grok Build CLI (grok)</option>
                      <option value="cli_qwen">Qwen CLI (qwen)</option>
                    </optgroup>
                    <optgroup label="Local Servers">
                      <option value="ollama">Local Ollama (Private)</option>
                    </optgroup>
                  </select>
                  <div className="absolute inset-y-0 right-0 flex items-center px-3 pointer-events-none text-muted-foreground">
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 9l-7 7-7-7"/></svg>
                  </div>
                </div>
              </div>

              {(settings.ai_mode || localStorage.getItem("generation_mode") || "gemini") === "cerebras" && (
                <>
                  <div>
                    <label className="block text-sm font-medium text-muted-foreground mb-1">Cerebras API Key</label>
                    <input
                      type="password"
                      value={settings.cerebras_api_key || ""}
                      onChange={e => setSettings({...settings, cerebras_api_key: e.target.value})}
                      className="w-full bg-secondary border border-border rounded-md px-4 py-2 text-foreground focus:outline-none focus:ring-1 focus:ring-ring placeholder:text-muted-foreground"
                      placeholder="csk-..."
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-muted-foreground mb-1">Cerebras Model</label>
                    <div className="flex gap-2">
                      <select
                        value={["qwen-3.8-27b", "gpt-oss-120b"].includes(settings.cerebras_model) ? settings.cerebras_model : "custom"}
                        onChange={e => {
                          if (e.target.value !== "custom") {
                            setSettings({...settings, cerebras_model: e.target.value})
                          }
                        }}
                        className="w-1/2 bg-secondary border border-border rounded-md px-4 py-2 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-ring cursor-pointer"
                      >
                        <option value="qwen-3.8-27b">Qwen 3.8 27B (Default · 450 RPM)</option>
                        <option value="gpt-oss-120b">GPT OSS 120B (High Reasoning · 5 RPM)</option>
                        <option value="custom">Custom Model Name...</option>
                      </select>
                      <input
                        type="text"
                        value={settings.cerebras_model || "qwen-3.8-27b"}
                        onChange={e => setSettings({...settings, cerebras_model: e.target.value})}
                        className="flex-1 bg-secondary border border-border rounded-md px-4 py-2 text-sm text-foreground font-mono focus:outline-none focus:ring-1 focus:ring-ring placeholder:text-muted-foreground"
                        placeholder="e.g. qwen-3.8-27b"
                      />
                    </div>
                    <p className="text-xs text-muted-foreground mt-1">Available models on developer tier: qwen-3.8-27b or gpt-oss-120b.</p>
                  </div>
                  
                  <TosWarning level="info" text="Cerebras provides $5 in starter credits upon activation. Additional usage requires pay-as-you-go credits." />
                  <div className="p-2.5 border rounded-md bg-status-interviewing/10 border-status-interviewing/20">
                    <div className="flex items-start gap-2 text-xs text-status-interviewing">
                      <ShieldCheck className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <div>
                        <span className="font-semibold">Privacy Safe — </span>
                        <span className="text-muted-foreground">
                          Cerebras does not retain or train models on customer prompts/outputs (~1,800 tokens/sec at 450 RPM). Read the{" "}
                          <a
                            href="https://www.cerebras.ai/policies"
                            target="_blank"
                            rel="noopener noreferrer"
                            className="underline hover:text-foreground inline-flex items-center gap-0.5 font-medium"
                          >
                            Cerebras Policies
                          </a>.
                        </span>
                      </div>
                    </div>
                  </div>
                </>
              )}

              {(settings.ai_mode || localStorage.getItem("generation_mode") || "gemini") === "gemini" && (
                <>
                  <div>
                    <label className="block text-sm font-medium text-muted-foreground mb-1">Gemini API Key</label>
                    <input
                      type="password"
                      value={settings.gemini_api_key || ""}
                      onChange={e => setSettings({...settings, gemini_api_key: e.target.value})}
                      className="w-full bg-secondary border border-border rounded-md px-4 py-2 text-foreground focus:outline-none focus:ring-1 focus:ring-ring placeholder:text-muted-foreground"
                      placeholder="AIza..."
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-muted-foreground mb-1">Gemini Model</label>
                    <input
                      type="text"
                      value={settings.gemini_model || "gemini-2.5-flash"}
                      onChange={e => setSettings({...settings, gemini_model: e.target.value})}
                      className="w-full bg-secondary border border-border rounded-md px-4 py-2 text-sm text-foreground font-mono focus:outline-none focus:ring-1 focus:ring-ring placeholder:text-muted-foreground"
                      placeholder="gemini-2.5-flash"
                    />
                  </div>
                  
                  <TosWarning level="warn" text="Google Free Tier API may use your prompts and outputs for model training. Switch to a paid key or use Cerebras Cloud / Local Ollama for privacy." />
                </>
              )}

              {["openai", "anthropic", "grok"].includes(localStorage.getItem("generation_mode") || "gemini") && (
                <div className="p-4 bg-status-applied/10 border border-status-applied/20 rounded-md text-sm text-status-applied">
                  This provider isn't wired up on the backend yet — generation requests will fail with an error.
                  Switch to Google Gemini or Local Ollama above.
                </div>
              )}

              {(localStorage.getItem("generation_mode") || "gemini") === "ollama" && (
                <>
                  <div>
                    <label className="block text-sm font-medium text-muted-foreground mb-1">Ollama Server URL</label>
                    <input
                      type="text"
                      value={settings.ollama_url || "http://localhost:11434"}
                      onChange={e => setSettings({...settings, ollama_url: e.target.value})}
                      className="w-full bg-secondary border border-border rounded-md px-4 py-2 text-foreground focus:outline-none focus:ring-1 focus:ring-ring font-mono"
                      placeholder="http://localhost:11434"
                    />
                  </div>
                  
                  <TosWarning level="private" text="100% local. Your data never leaves your machine. Pull models with: ollama pull llama3.1" />
                </>
              )}

              <div>
                <label className="block text-sm font-medium text-muted-foreground mb-1">Custom AI Tailoring Guidelines</label>
                <textarea
                  value={settings.custom_guidelines || ""}
                  onChange={e => setSettings({...settings, custom_guidelines: e.target.value})}
                  className="w-full h-24 bg-secondary border border-border rounded-md px-4 py-2 text-foreground focus:outline-none focus:ring-1 focus:ring-ring text-sm resize-none custom-scrollbar"
                  placeholder="e.g. Keep resume job titles exactly as they are. Sound humble, focus on system design and scaling bullet points, avoid corporate jargon."
                />
                <p className="text-xs text-muted-foreground mt-1">These custom directives are safely appended to all resume and cover letter generation prompts.</p>
              </div>
            </div>
          </div>

          <div className="bg-card rounded-lg border border-border p-6 space-y-4">
            <h3 className="text-base font-semibold text-foreground mb-2">Notifications</h3>

            <div>
              <label className="block text-sm font-medium text-muted-foreground mb-1">Telegram Chat ID</label>
              <input
                type="text"
                value={settings.telegram_chat_id || ""}
                onChange={e => setSettings({...settings, telegram_chat_id: e.target.value})}
                className="w-full bg-secondary border border-border rounded-md px-4 py-2 text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                placeholder="e.g. 123456789"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-muted-foreground mb-1">Telegram Bot Token (Stored Encrypted)</label>
              <input
                type="password"
                value={settings.telegram_bot_token || ""}
                onChange={e => setSettings({...settings, telegram_bot_token: e.target.value})}
                className="w-full bg-secondary border border-border rounded-md px-4 py-2 text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                placeholder="e.g. 1234:ABCDEF..."
              />
            </div>

            <div className="flex items-center gap-3">
              <input
                type="checkbox"
                id="telegram_toggle"
                checked={settings.telegram_alerts_enabled !== false}
                onChange={e => setSettings({...settings, telegram_alerts_enabled: e.target.checked})}
                className="w-4 h-4 rounded bg-secondary border-border text-primary focus:ring-ring"
              />
              <label htmlFor="telegram_toggle" className="text-sm font-medium text-foreground">Enable Telegram Push Alerts</label>
            </div>


          </div>

          <div className="bg-card rounded-lg border border-border p-6 space-y-4">
            <h3 className="text-base font-semibold text-foreground mb-2">Data & Sync</h3>

            <div className="flex items-center gap-3">
              <input
                type="checkbox"
                id="crowdsource_toggle"
                checked={settings.crowdsourcing_enabled !== false}
                onChange={e => setSettings({...settings, crowdsourcing_enabled: e.target.checked})}
                className="w-4 h-4 rounded bg-secondary border-border text-primary focus:ring-ring cursor-pointer"
              />
              <label htmlFor="crowdsource_toggle" className="text-sm font-medium text-foreground">
                Enable Crowdsourcing API Sync
              </label>
            </div>
            <p className="text-xs text-muted-foreground -mt-2">
              Sync unpushed jobs and pull new jobs from the community pool.
            </p>

          </div>


      </div>
    </div>
  )
}
