import { useState, useRef, useMemo } from 'react';
import { Upload, AlertCircle, FileText, CheckCircle2, ChevronDown, ChevronRight, Loader2 } from 'lucide-react';
import { Dialog } from './ui/dialog';
import { Button } from './ui/button';
import { Field, Select } from './ui/field';
import { useToast } from './ui/toast';
import type { TrackedApplication } from '../types/tracker';
import { STATUS_CONFIG } from '../types/tracker';
import { addTrackedApplications } from '../lib/profileStorage';
import {
  parseCsv,
  parseJsonImport,
  analyzeImportData,
  validateImportLimits,
  TARGET_COLUMN_LABELS,
  type TargetColumn,
  type ColumnMapping,
  type TrackerSource,
} from '../lib/trackerIo';

const SOURCE_LABELS: Record<TrackerSource, string> = {
  careeragent: 'CareerAgent export',
  teal: 'Teal tracker',
  huntr: 'Huntr board',
  simplify: 'Simplify tracker',
  generic: 'Generic spreadsheet',
};

const CHUNK_SIZE = 25;

interface TrackerImportDialogProps {
  open: boolean;
  onClose: () => void;
  existingApps: TrackedApplication[];
  onImportComplete: () => void;
}

export function TrackerImportDialog({
  open,
  onClose,
  existingApps,
  onImportComplete,
}: TrackerImportDialogProps) {
  const [file, setFile] = useState<File | null>(null);
  const [rawRows, setRawRows] = useState<string[][] | null>(null);
  const [customMapping, setCustomMapping] = useState<Partial<ColumnMapping>>({});
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isLoadingFile, setIsLoadingFile] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [progress, setProgress] = useState<{ current: number; total: number } | null>(null);
  const [showMappingConfig, setShowMappingConfig] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const toast = useToast();

  const resetState = () => {
    setFile(null);
    setRawRows(null);
    setCustomMapping({});
    setErrorMessage(null);
    setIsLoadingFile(false);
    setIsImporting(false);
    setProgress(null);
    setShowMappingConfig(false);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleClose = () => {
    if (isImporting) return;
    resetState();
    onClose();
  };

  const handleFilePicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const pickedFile = e.target.files?.[0];
    if (!pickedFile) return;

    setErrorMessage(null);

    // 1. Validate file size cap (5 MB)
    const limitCheck = validateImportLimits({ fileSize: pickedFile.size });
    if (!limitCheck.valid) {
      setErrorMessage(limitCheck.error ?? `File exceeds the 5 MB limit.`);
      return;
    }

    setFile(pickedFile);
    setIsLoadingFile(true);

    try {
      const fileName = pickedFile.name.toLowerCase();
      let table: string[][] = [];

      if (fileName.endsWith('.json')) {
        const text = await pickedFile.text();
        const jsonApps = parseJsonImport(text);
        if (!jsonApps || jsonApps.length === 0) {
          throw new Error('No valid applications found in this JSON file.');
        }

        // Convert JSON to tabular representation for uniform analysis
        const headers = [
          'Company',
          'Title',
          'Stage',
          'Applied Date',
          'URL',
          'Location',
          'Salary',
          'Notes',
        ];
        const rows = jsonApps.map((a) => [
          a.company,
          a.title,
          STATUS_CONFIG[a.status]?.label ?? a.status,
          a.appliedDate ? a.appliedDate.slice(0, 10) : '',
          a.url || '',
          a.location || '',
          a.salary || '',
          a.notes || '',
        ]);
        table = [headers, ...rows];
      } else if (fileName.endsWith('.xlsx')) {
        // Lazy-load xlsx parser
        const { parseXlsxFile } = await import('../lib/xlsx');
        const buf = new Uint8Array(await pickedFile.arrayBuffer());
        table = await parseXlsxFile(buf);
      } else {
        // Default to CSV parser
        const text = await pickedFile.text();
        table = parseCsv(text);
      }

      if (table.length === 0) {
        throw new Error('The selected file appears to be empty.');
      }

      // Check row count limit (2,000 rows)
      const rowCheck = validateImportLimits({ rowCount: table.length - 1 });
      if (!rowCheck.valid) {
        setErrorMessage(rowCheck.error ?? 'Imports are limited to 2,000 rows at a time.');
        setRawRows(null);
        return;
      }

      setRawRows(table);
      setCustomMapping({});
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Could not read the file.');
      setRawRows(null);
    } finally {
      setIsLoadingFile(false);
    }
  };

  const analysis = useMemo(() => {
    if (!rawRows || rawRows.length === 0) return null;
    return analyzeImportData(rawRows, existingApps, customMapping);
  }, [rawRows, existingApps, customMapping]);

  const handleMappingChange = (targetCol: TargetColumn, header: string) => {
    setCustomMapping((prev) => ({
      ...prev,
      [targetCol]: header === '__none' ? null : header,
    }));
  };

  const executeImport = async () => {
    if (!analysis) return;
    const toImportRows = analysis.rows.filter((r) => r.isValid && !r.isDuplicate);
    if (toImportRows.length === 0) return;

    setIsImporting(true);
    setProgress({ current: 0, total: toImportRows.length });

    try {
      const itemsToAdd = toImportRows.map((r) => ({
        company: r.company,
        title: r.title,
        status: r.status,
        appliedDate: r.appliedDate,
        url: r.url ?? '',
        location: r.location,
        salary: r.salary,
        notes: r.notes,
      }));

      let imported = 0;
      for (let i = 0; i < itemsToAdd.length; i += CHUNK_SIZE) {
        const chunk = itemsToAdd.slice(i, i + CHUNK_SIZE);
        addTrackedApplications(chunk);
        imported += chunk.length;
        setProgress({ current: imported, total: itemsToAdd.length });
        // Yield to let the browser paint the progress indicator
        await new Promise((resolve) => setTimeout(resolve, 40));
      }

      toast(
        `Imported ${itemsToAdd.length} application${itemsToAdd.length === 1 ? '' : 's'}${
          analysis.duplicateCount > 0 ? ` (${analysis.duplicateCount} duplicates skipped)` : ''
        }`,
        'success'
      );
      onImportComplete();
      handleClose();
    } catch (err) {
      toast(`Import failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
      setIsImporting(false);
    }
  };

  const targetColumns = Object.keys(TARGET_COLUMN_LABELS) as TargetColumn[];

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      title="Import applications"
      description="Bring your jobs from CSV, Excel (.xlsx), JSON, Teal, Huntr or Simplify into CareerAgent."
      size="xl"
      dismissible={!isImporting}
      footer={
        <>
          <Button onClick={handleClose} disabled={isImporting}>
            Cancel
          </Button>
          {analysis && (
            <Button
              variant="primary"
              disabled={isImporting || analysis.toAddCount === 0 || Boolean(analysis.limitError)}
              onClick={executeImport}
            >
              {isImporting ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  Importing...
                </>
              ) : (
                `Import ${analysis.toAddCount} job${analysis.toAddCount === 1 ? '' : 's'}`
              )}
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-5">
        {/* File Picker / Drop Zone */}
        {!rawRows && (
          <div className="space-y-4">
            <div
              onClick={() => fileInputRef.current?.click()}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const dropped = e.dataTransfer.files[0];
                if (dropped && fileInputRef.current) {
                  const dt = new DataTransfer();
                  dt.items.add(dropped);
                  fileInputRef.current.files = dt.files;
                  const event = new Event('change', { bubbles: true });
                  fileInputRef.current.dispatchEvent(event);
                }
              }}
              className="flex flex-col items-center justify-center rounded-sm border border-dashed border-border-strong bg-muted/30 p-8 text-center transition-colors hover:border-foreground/40 hover:bg-muted/50 cursor-pointer"
            >
              <Upload className="size-8 text-muted-foreground mb-3" />
              <p className="text-sm font-medium text-foreground">Click to upload or drag and drop</p>
              <p className="text-xs text-muted-foreground mt-1">
                CSV, Excel (.xlsx), or JSON files up to 5 MB (max 2,000 rows)
              </p>
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,.xlsx,.json,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv,application/json"
                onChange={handleFilePicked}
                className="hidden"
                disabled={isLoadingFile}
              />
            </div>

            {isLoadingFile && (
              <div className="flex items-center justify-center gap-2 py-4 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" />
                Reading and analyzing file...
              </div>
            )}

            {errorMessage && (
              <div className="flex items-start gap-2.5 rounded-sm border border-danger/30 bg-danger/10 p-3 text-sm text-danger">
                <AlertCircle className="size-4 shrink-0 mt-0.5" />
                <span>{errorMessage}</span>
              </div>
            )}
          </div>
        )}

        {/* Progress bar during active import */}
        {isImporting && progress && (
          <div className="space-y-2 rounded-sm border border-border bg-card p-4">
            <div className="flex justify-between text-sm text-foreground">
              <span>Importing applications...</span>
              <span className="tabular-nums font-mono text-muted-foreground">
                {progress.current} / {progress.total}
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
              <div
                className="h-full bg-foreground transition-all duration-150"
                style={{
                  width: `${Math.round((progress.current / Math.max(1, progress.total)) * 100)}%`,
                }}
              />
            </div>
            <p className="text-xs text-muted-foreground">
              Adding jobs and syncing to your account in chunks. Please keep this tab open.
            </p>
          </div>
        )}

        {/* Preview & Mapping Section */}
        {analysis && !isImporting && (
          <div className="space-y-4">
            {/* File & Source header */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-sm border border-border bg-muted/20 p-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <FileText className="size-4 shrink-0 text-muted-foreground" />
                <span className="truncate text-sm font-medium text-foreground">
                  {file?.name}
                </span>
                <span className="rounded-xs border border-border bg-muted px-2 py-0.5 text-xs font-normal text-muted-foreground">
                  {SOURCE_LABELS[analysis.source]}
                </span>
              </div>
              <Button
                size="sm"
                onClick={() => {
                  setRawRows(null);
                  setFile(null);
                }}
              >
                Change file
              </Button>
            </div>

            {/* Limit error if present */}
            {analysis.limitError && (
              <div className="flex items-center gap-2 rounded-sm border border-danger/30 bg-danger/10 p-3 text-sm text-danger">
                <AlertCircle className="size-4 shrink-0" />
                <span>{analysis.limitError}</span>
              </div>
            )}

            {/* Stat Counters */}
            <div className="grid grid-cols-3 gap-3">
              <div className="rounded-sm border border-border bg-card p-3">
                <div className="text-xs font-normal text-muted-foreground">Ready to add</div>
                <div className="mt-1 text-2xl font-light tabular-nums text-foreground">
                  {analysis.toAddCount}
                </div>
              </div>
              <div className="rounded-sm border border-border bg-card p-3">
                <div className="text-xs font-normal text-muted-foreground">Duplicates (skipped)</div>
                <div className="mt-1 text-2xl font-light tabular-nums text-muted-foreground">
                  {analysis.duplicateCount}
                </div>
              </div>
              <div className="rounded-sm border border-border bg-card p-3">
                <div className="text-xs font-normal text-muted-foreground">Invalid rows</div>
                <div className="mt-1 text-2xl font-light tabular-nums text-muted-foreground">
                  {analysis.errorCount}
                </div>
              </div>
            </div>

            {/* Column Mapping Accordion */}
            <div className="rounded-sm border border-border bg-card">
              <button
                type="button"
                onClick={() => setShowMappingConfig((v) => !v)}
                className="flex w-full items-center justify-between p-3.5 text-left text-sm font-medium text-foreground hover:bg-muted/30 cursor-pointer"
              >
                <div className="flex items-center gap-2">
                  {showMappingConfig ? (
                    <ChevronDown className="size-4 text-muted-foreground" />
                  ) : (
                    <ChevronRight className="size-4 text-muted-foreground" />
                  )}
                  <span>Column mapping</span>
                  <span className="text-xs font-normal text-muted-foreground">
                    ({Object.values(analysis.mapping).filter(Boolean).length} mapped)
                  </span>
                </div>
                <span className="text-xs font-normal text-muted-foreground">
                  {showMappingConfig ? 'Hide' : 'Customize'}
                </span>
              </button>

              {showMappingConfig && (
                <div className="border-t border-border p-4">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {targetColumns.map((colKey) => {
                      const info = TARGET_COLUMN_LABELS[colKey];
                      const currentVal = analysis.mapping[colKey] ?? '__none';

                      return (
                        <Field
                          key={colKey}
                          label={
                            <span className="inline-flex items-center gap-1 text-xs">
                              {info.label}
                              {info.required && (
                                <span className="text-danger" title="Required">
                                  *
                                </span>
                              )}
                            </span>
                          }
                        >
                          <Select
                            value={currentVal}
                            onChange={(e) => handleMappingChange(colKey, e.target.value)}
                            className="h-8 text-xs font-normal"
                          >
                            <option value="__none">
                              {info.required ? '— Choose a column —' : '— Not mapped —'}
                            </option>
                            {analysis.headers.map((h) => (
                              <option key={h} value={h}>
                                {h}
                              </option>
                            ))}
                          </Select>
                        </Field>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Data Preview Table */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-muted-foreground">
                  Preview (showing first {Math.min(analysis.rows.length, 10)} of {analysis.rows.length} rows)
                </span>
                {analysis.duplicateCount > 0 && (
                  <span className="text-xs text-muted-foreground">
                    Duplicates are matched against existing items and earlier rows
                  </span>
                )}
              </div>

              <div className="max-h-60 overflow-x-auto overflow-y-auto rounded-sm border border-border bg-card">
                <table className="w-full text-left text-xs font-normal">
                  <thead className="sticky top-0 border-b border-border bg-muted/60 text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 font-medium">Status</th>
                      <th className="px-3 py-2 font-medium">Company</th>
                      <th className="px-3 py-2 font-medium">Title</th>
                      <th className="px-3 py-2 font-medium">Stage</th>
                      <th className="px-3 py-2 font-medium">Applied Date</th>
                      <th className="px-3 py-2 font-medium">Location</th>
                      <th className="px-3 py-2 font-medium">Salary</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {analysis.rows.slice(0, 10).map((r, i) => (
                      <tr
                        key={i}
                        className={
                          r.isDuplicate
                            ? 'bg-muted/30 text-muted-foreground'
                            : !r.isValid
                            ? 'bg-danger/5 text-muted-foreground'
                            : 'hover:bg-muted/20'
                        }
                      >
                        <td className="px-3 py-2 whitespace-nowrap">
                          {r.isDuplicate ? (
                            <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                              Duplicate
                            </span>
                          ) : !r.isValid ? (
                            <span className="inline-flex items-center gap-1 text-[11px] text-danger">
                              <AlertCircle className="size-3" />
                              {r.error}
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[11px] text-success">
                              <CheckCircle2 className="size-3" />
                              Add
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 font-medium text-foreground max-w-[140px] truncate">
                          {r.company || '—'}
                        </td>
                        <td className="px-3 py-2 max-w-[160px] truncate text-foreground">
                          {r.title || '—'}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <span
                            className={`inline-block rounded-xs px-1.5 py-0.5 text-[10px] ${
                              STATUS_CONFIG[r.status]?.pill ?? 'bg-muted'
                            }`}
                          >
                            {STATUS_CONFIG[r.status]?.label ?? r.status}
                          </span>
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap text-muted-foreground">
                          {r.appliedDate ? r.appliedDate.slice(0, 10) : '—'}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap text-muted-foreground max-w-[120px] truncate">
                          {r.location || '—'}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap text-muted-foreground">
                          {r.salary || '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
}
