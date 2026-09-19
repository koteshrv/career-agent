import { useState } from "react"
import { X } from "lucide-react"

export function ApiSyncConfig({ settings, onChange }: { settings: any, onChange: (s: any) => void }) {
  const [keywordInput, setKeywordInput] = useState("")

  const parseList = (raw: string | null | undefined): string[] => {
    if (!raw) return []
    try {
      const parsed = JSON.parse(raw)
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }

  const keywords = parseList(settings?.search_keywords)
  const setKeywords = (kws: string[]) => onChange({ ...settings, search_keywords: JSON.stringify(kws) })

  const addKeyword = () => {
    const v = keywordInput.trim().toLowerCase()
    if (v && !keywords.includes(v)) setKeywords([...keywords, v])
    setKeywordInput("")
  }

  const handleKeywordKey = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault()
      addKeyword()
    } else if (e.key === "Backspace" && !keywordInput && keywords.length) {
      setKeywords(keywords.slice(0, -1))
    }
  }

  const removeKeyword = (kw: string) => setKeywords(keywords.filter(k => k !== kw))

  return (
    <div className="bg-card rounded-lg border border-border p-6 space-y-6">
      <div>
        <h3 className="text-base font-semibold text-foreground">API Sync Configuration</h3>
        <p className="text-sm text-muted-foreground mt-1">Keywords and limits for the background scraper. (Target companies are managed in the Portals page).</p>
      </div>

      {/* Keywords */}
      <div>
        <label className="block text-sm font-medium text-muted-foreground mb-2">Search Keywords</label>
        <div className="flex flex-wrap gap-2 bg-secondary border border-border rounded-md p-3 focus-within:ring-1 focus-within:ring-ring transition-colors">
          {keywords.map(kw => (
            <span key={kw} className="flex items-center gap-1.5 bg-primary/10 text-primary border border-primary/20 rounded-full pl-3 pr-1.5 py-1 text-xs font-medium">
              {kw}
              <button onClick={() => removeKeyword(kw)} className="hover:bg-accent rounded-full p-0.5 transition-colors">
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}
          <input
            type="text"
            value={keywordInput}
            onChange={e => setKeywordInput(e.target.value)}
            onKeyDown={handleKeywordKey}
            onBlur={addKeyword}
            placeholder={keywords.length ? "Add keyword..." : "e.g. python, backend, data engineer"}
            className="flex-1 min-w-[140px] bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
          />
        </div>
        <p className="text-xs text-muted-foreground mt-1">Press Enter or comma to add. A job matches if its title contains any keyword.</p>
      </div>

      {/* Max Pages */}
      <div>
        <label className="block text-sm font-medium text-muted-foreground mb-2">Max Pages to Scrape (Pagination limit)</label>
        <input
          type="number"
          min="1"
          max="50"
          value={settings?.max_pages || 3}
          onChange={e => onChange({ ...settings, max_pages: parseInt(e.target.value) || 3 })}
          className="w-full bg-secondary border border-border rounded-md px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-ring transition-colors"
        />
        <p className="text-xs text-muted-foreground mt-1">Maximum number of job list pages to scrape per company (default 3).</p>
      </div>
    </div>
  )
}
