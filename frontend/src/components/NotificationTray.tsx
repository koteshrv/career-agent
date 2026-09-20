import { Bell, CheckCircle2, XCircle, Loader2, X, Terminal, Clock, Activity, AlertTriangle, ChevronRight, Square, StopCircle } from 'lucide-react'
import { useState, useRef, useEffect } from 'react'
import { useTasks, clearCompletedTasks, clearTask, cancelTask, type Task } from '../lib/useTasks'
import { motion, AnimatePresence } from 'framer-motion'

export function NotificationTray() {
  const { tasks, activeTasks, completedTasks } = useTasks()
  const [isOpen, setIsOpen] = useState(false)
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null)
  const ref = useRef<HTMLDivElement>(null)

  // Keep selectedTask up-to-date with live progress
  const selectedTask = selectedTaskId ? tasks.find(t => t.id === selectedTaskId) || null : null

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (ref.current && !ref.current.contains(event.target as Node)) {
        setIsOpen(false)
      }
    }
    document.addEventListener("mousedown", handleClickOutside)
    return () => document.removeEventListener("mousedown", handleClickOutside)
  }, [])

  return (
    <div className="relative flex items-center" ref={ref}>
      <button 
        onClick={() => setIsOpen(!isOpen)}
        className="relative w-9 h-9 flex items-center justify-center rounded-full hover:bg-accent transition-colors text-muted-foreground hover:text-foreground group"
        title="Notifications"
      >
        <Bell className="w-5 h-5" />
        {activeTasks.length > 0 && (
          <span className="absolute top-1.5 right-1.5 w-2 h-2 bg-primary rounded-full animate-pulse shadow-primary" />
        )}
      </button>

      <AnimatePresence>
        {isOpen && (
          <motion.div 
            initial={{ opacity: 0, y: 8, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.96 }}
            transition={{ duration: 0.15 }}
            className="absolute right-0 top-full mt-2 w-84 sm:w-96 max-h-[80vh] overflow-y-auto custom-scrollbar bg-card border border-border rounded-xl shadow-2xl z-50 flex flex-col"
          >
            <div className="p-3.5 border-b border-border sticky top-0 bg-card/95 backdrop-blur-md z-10 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <h3 className="font-semibold text-sm text-foreground">Notifications</h3>
                {activeTasks.length > 0 && (
                  <span className="text-[11px] font-medium bg-primary/15 text-primary px-2 py-0.5 rounded-full animate-pulse">
                    {activeTasks.length} running
                  </span>
                )}
              </div>
              <div className="flex items-center gap-3">
                {completedTasks.length > 0 && (
                  <button onClick={clearCompletedTasks} className="text-xs font-medium text-muted-foreground hover:text-foreground transition-colors">
                    Clear all
                  </button>
                )}
              </div>
            </div>
            
            <div className="p-3 flex flex-col gap-2">
              {activeTasks.length === 0 && completedTasks.length === 0 && (
                <div className="p-8 text-center text-muted-foreground flex flex-col items-center">
                  <Bell className="w-8 h-8 mb-2 opacity-20" />
                  <p className="text-sm font-medium">No recent background activity</p>
                  <p className="text-xs opacity-70 mt-1">Actions like syncs and evaluations will appear here.</p>
                </div>
              )}

              {activeTasks.map(task => (
                <TaskItem 
                  key={task.id} 
                  task={task} 
                  onSelect={() => setSelectedTaskId(task.id)} 
                />
              ))}
              
              {completedTasks.map(task => (
                <TaskItem 
                  key={task.id} 
                  task={task} 
                  onSelect={() => setSelectedTaskId(task.id)} 
                />
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Background Task Details Modal */}
      <AnimatePresence>
        {selectedTask && (
          <TaskDetailModal 
            task={selectedTask} 
            onClose={() => setSelectedTaskId(null)} 
          />
        )}
      </AnimatePresence>
    </div>
  )
}

function TaskItem({ task, onSelect }: { task: Task; onSelect: () => void }) {
  const isRunning = task.status === 'RUNNING'
  const isSuccess = task.status === 'SUCCESS'
  const isFailed = task.status === 'FAILED'
  const isCancelled = task.status === 'CANCELLED'

  const timeAgo = (ts: number) => {
    const diff = Math.max(0, Math.floor(Date.now() / 1000) - ts)
    if (diff < 60) return 'Just now'
    if (diff < 3600) return `${Math.floor(diff/60)}m ago`
    return `${Math.floor(diff/3600)}h ago`
  }

  return (
    <div 
      onClick={onSelect}
      role="button"
      tabIndex={0}
      className={`group p-3 rounded-xl border transition-all flex gap-3 shadow-xs cursor-pointer ${
        isRunning 
          ? 'bg-primary/5 border-primary/25 hover:bg-primary/10' 
          : 'bg-secondary/30 border-border/60 hover:bg-secondary/70 hover:border-border'
      }`}
    >
      <div className={`shrink-0 w-8 h-8 rounded-full flex items-center justify-center mt-0.5 ${
        isRunning 
          ? 'bg-primary/20 text-primary' 
          : isSuccess 
            ? 'bg-emerald-500/15 text-emerald-500' 
            : isCancelled
              ? 'bg-amber-500/15 text-amber-500'
              : 'bg-destructive/15 text-destructive'
      }`}>
        {isRunning && <Loader2 className="w-4 h-4 animate-spin" />}
        {isSuccess && <CheckCircle2 className="w-4 h-4" />}
        {isCancelled && <StopCircle className="w-4 h-4" />}
        {isFailed && <XCircle className="w-4 h-4" />}
      </div>
      <div className="flex-1 min-w-0 flex flex-col justify-center">
        <div className="flex items-center justify-between mb-0.5">
          <p className="text-xs font-semibold text-foreground truncate pr-2">{task.title}</p>
          <div className="flex items-center gap-1.5 shrink-0">
            <span className="text-[11px] text-muted-foreground whitespace-nowrap">
              {timeAgo(task.completed_at || task.started_at)}
            </span>
            {isRunning ? (
              <button 
                onClick={(e) => { 
                  e.stopPropagation(); 
                  cancelTask(task.id); 
                }} 
                className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-destructive/15 text-destructive transition-all"
                title="Stop task"
              >
                <Square className="w-3 h-3 fill-current" />
              </button>
            ) : (
              <button 
                onClick={(e) => { 
                  e.stopPropagation(); 
                  clearTask(task.id); 
                }} 
                className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-all"
                title="Dismiss"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
            <ChevronRight className="w-3.5 h-3.5 text-muted-foreground/40 group-hover:text-foreground transition-colors" />
          </div>
        </div>
        
        <p className={`text-xs truncate ${isFailed ? 'text-destructive font-medium' : isCancelled ? 'text-amber-500 font-medium' : 'text-muted-foreground'}`}>
          {task.description || (isRunning ? 'Processing...' : 'Finished')}
        </p>
        
        {isRunning && task.progress > 0 && (
          <div className="w-full h-1.5 bg-secondary rounded-full mt-2 overflow-hidden border border-border/40">
            <div 
              className="h-full bg-primary transition-all duration-300 ease-out rounded-full"
              style={{ width: `${task.progress}%` }}
            />
          </div>
        )}
      </div>
    </div>
  )
}

function TaskDetailModal({ task, onClose }: { task: Task; onClose: () => void }) {
  const isRunning = task.status === 'RUNNING'
  const isSuccess = task.status === 'SUCCESS'
  const isFailed = task.status === 'FAILED'
  const isCancelled = task.status === 'CANCELLED'

  // Live timer state that increments every second when task is running
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!isRunning) return
    const interval = setInterval(() => {
      setNow(Date.now())
    }, 1000)
    return () => clearInterval(interval)
  }, [isRunning])

  const formatTimestamp = (ts?: number | null) => {
    if (!ts) return '—'
    const date = new Date(ts * 1000)
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  }

  const durationSec = Math.max(
    0,
    Math.floor((task.completed_at || now / 1000) - task.started_at)
  )

  const formatDuration = (s: number) => {
    if (s < 60) return `${s}s`
    const mins = Math.floor(s / 60)
    const rem = s % 60
    return `${mins}m ${rem}s`
  }

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
      {/* Backdrop */}
      <motion.div 
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        onClick={onClose}
        className="fixed inset-0 bg-black/60 backdrop-blur-xs"
      />

      {/* Modal Dialog */}
      <motion.div 
        initial={{ opacity: 0, scale: 0.95, y: 10 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.95, y: 10 }}
        className="relative w-full max-w-lg bg-card border border-border rounded-2xl shadow-2xl overflow-hidden flex flex-col z-10"
      >
        {/* Header */}
        <div className="p-5 border-b border-border flex items-center justify-between bg-secondary/30">
          <div className="flex items-center gap-3">
            <div className={`w-10 h-10 rounded-xl flex items-center justify-center shadow-xs ${
              isRunning 
                ? 'bg-primary/20 text-primary border border-primary/30' 
                : isSuccess 
                  ? 'bg-emerald-500/15 text-emerald-500 border border-emerald-500/30'
                  : isCancelled
                    ? 'bg-amber-500/15 text-amber-500 border border-amber-500/30'
                    : 'bg-destructive/15 text-destructive border border-destructive/30'
            }`}>
              {isRunning && <Loader2 className="w-5 h-5 animate-spin" />}
              {isSuccess && <CheckCircle2 className="w-5 h-5" />}
              {isCancelled && <StopCircle className="w-5 h-5" />}
              {isFailed && <XCircle className="w-5 h-5" />}
            </div>
            <div>
              <h3 className="font-bold text-base text-foreground flex items-center gap-2">
                {task.title}
                <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full uppercase tracking-wider ${
                  isRunning 
                    ? 'bg-primary/20 text-primary' 
                    : isSuccess 
                      ? 'bg-emerald-500/20 text-emerald-500'
                      : isCancelled
                        ? 'bg-amber-500/20 text-amber-500'
                        : 'bg-destructive/20 text-destructive'
                }`}>
                  {task.status}
                </span>
              </h3>
              <p className="text-xs text-muted-foreground font-mono mt-0.5">ID: {task.id.slice(0, 13)}...</p>
            </div>
          </div>
          <button 
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body Content */}
        <div className="p-5 flex flex-col gap-4 max-h-[70vh] overflow-y-auto custom-scrollbar">
          {/* Status Message */}
          <div className={`p-3.5 rounded-xl border ${
            isFailed 
              ? 'bg-destructive/10 border-destructive/30 text-destructive'
              : isCancelled
                ? 'bg-amber-500/10 border-amber-500/30 text-amber-600 dark:text-amber-400'
                : 'bg-secondary/40 border-border/70 text-foreground'
          }`}>
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1">
              Current Status / Message
            </p>
            <p className="text-sm font-medium leading-relaxed">
              {task.description || (isRunning ? 'Job in progress...' : 'Completed')}
            </p>
            {task.error && (
              <div className="mt-2.5 pt-2 border-t border-destructive/20 flex items-start gap-2 text-xs text-destructive">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span className="font-mono break-all">{task.error}</span>
              </div>
            )}
          </div>

          {/* Progress (if running or has percentage) */}
          {(isRunning || task.progress > 0) && (
            <div>
              <div className="flex justify-between text-xs font-semibold mb-1.5 text-foreground">
                <span>Progress</span>
                <span>{task.progress}%</span>
              </div>
              <div className="w-full h-2 bg-secondary rounded-full overflow-hidden border border-border/50">
                <div 
                  className={`h-full transition-all duration-300 rounded-full ${
                    isFailed ? 'bg-destructive' : isCancelled ? 'bg-amber-500' : isSuccess ? 'bg-emerald-500' : 'bg-primary'
                  }`}
                  style={{ width: `${task.progress}%` }}
                />
              </div>
            </div>
          )}

          {/* Execution Details Grid */}
          <div className="grid grid-cols-3 gap-2.5">
            <div className="p-3 bg-secondary/20 rounded-xl border border-border/50">
              <span className="text-[11px] font-medium text-muted-foreground flex items-center gap-1 mb-1">
                <Clock className="w-3 h-3" /> Started
              </span>
              <p className="text-xs font-semibold text-foreground">
                {formatTimestamp(task.started_at)}
              </p>
            </div>
            <div className="p-3 bg-secondary/20 rounded-xl border border-border/50">
              <span className="text-[11px] font-medium text-muted-foreground flex items-center gap-1 mb-1">
                <CheckCircle2 className="w-3 h-3" /> Ended
              </span>
              <p className="text-xs font-semibold text-foreground">
                {task.completed_at ? formatTimestamp(task.completed_at) : 'Running...'}
              </p>
            </div>
            <div className="p-3 bg-secondary/20 rounded-xl border border-border/50">
              <span className="text-[11px] font-medium text-muted-foreground flex items-center gap-1 mb-1">
                <Activity className="w-3 h-3" /> Duration
              </span>
              <p className="text-xs font-semibold text-foreground font-mono">
                {formatDuration(durationSec)}
              </p>
            </div>
          </div>

          {/* Background Activity Stream / Step Logs */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                <Terminal className="w-3.5 h-3.5 text-primary" />
                Background Activity Stream
              </span>
              <span className="text-[10px] text-muted-foreground">
                {(task.logs?.length || 0) + 1} steps recorded
              </span>
            </div>

            <div className="bg-black/80 dark:bg-black/90 text-emerald-400 font-mono text-xs rounded-xl p-3 max-h-48 overflow-y-auto custom-scrollbar border border-white/10 flex flex-col gap-1 shadow-inner">
              <div className="text-muted-foreground text-[11px] pb-1 border-b border-white/10 mb-1">
                [task initialized at {formatTimestamp(task.started_at)}]
              </div>

              {task.logs && task.logs.length > 0 ? (
                task.logs.map((log, idx) => (
                  <div key={idx} className="flex items-start gap-2 leading-tight">
                    <span className="text-muted-foreground/70 shrink-0 select-none">
                      [{formatTimestamp(log.time)}]
                    </span>
                    <span className="text-gray-200 break-words">{log.message}</span>
                  </div>
                ))
              ) : (
                <div className="flex items-start gap-2 leading-tight">
                  <span className="text-muted-foreground/70 shrink-0 select-none">
                    [{formatTimestamp(task.started_at)}]
                  </span>
                  <span className="text-gray-200 break-words">
                    {task.description || "Task in execution"}
                  </span>
                </div>
              )}

              {task.completed_at && (
                <div className={`mt-1 pt-1 border-t border-white/10 text-[11px] ${
                  isFailed ? 'text-rose-400' : isCancelled ? 'text-amber-400' : 'text-emerald-400'
                }`}>
                  [{formatTimestamp(task.completed_at)}] {isFailed ? 'Task exited with error' : isCancelled ? 'Task stopped by user' : 'Task finished successfully'}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="p-4 border-t border-border bg-secondary/20 flex items-center justify-between gap-3">
          {isRunning ? (
            <button 
              onClick={() => cancelTask(task.id)}
              className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-destructive/15 text-destructive hover:bg-destructive/25 border border-destructive/30 transition-colors flex items-center gap-1.5"
            >
              <Square className="w-3 h-3 fill-current" />
              Stop Task
            </button>
          ) : (
            <div />
          )}
          <button 
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-secondary hover:bg-accent text-foreground transition-colors border border-border"
          >
            Close
          </button>
        </div>
      </motion.div>
    </div>
  )
}
