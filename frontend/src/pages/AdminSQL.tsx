import React, { useState, useRef } from 'react';
import axios from 'axios';
import {
  Play, Terminal, CheckCircle2, Timer, ChevronDown,
  Trash2, Maximize2, Minimize2,
  Download, Database, Search, ShieldAlert, ShieldCheck, Table2
} from 'lucide-react';
import { API_BASE_URL } from '../config';
import { PageHeader, Badge, Button, Notice } from '../components/ui';

interface ColumnInfo {
  cid: number;
  name: string;
  type: string;
  notnull: number;
  dflt_value: any;
  pk: number;
}

interface QueryResult {
  records: any[];
  columns?: ColumnInfo[];
  total?: number;
  count?: number;
  executionTime?: number;
}

const API_BASE = `${API_BASE_URL}/api/admin/sql`;

const cell = (val: any) => val === null ? <span className="text-slate-300 italic">NULL</span> : String(val);

const AdminSQL: React.FC = () => {
  const [query, setQuery] = useState('');
  const [queryResult, setQueryResult] = useState<QueryResult | null>(null);
  const [queryError, setQueryError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [isConsoleExpanded, setIsConsoleExpanded] = useState(false);
  const [tables, setTables] = useState<{name: string, type: string}[]>([]);
  const [databases, setDatabases] = useState<{seq: number, name: string, file: string}[]>([]);
  const [selectedDb, setSelectedDb] = useState<string>('main');
  const [selectedTable, setSelectedTable] = useState<string | null>(null);
  const [isExpertMode, setIsExpertMode] = useState(false);
  const [showTables, setShowTables] = useState(false);
  const [tableFilter, setTableFilter] = useState('');

  const resultsRef = useRef<HTMLDivElement>(null);

  React.useEffect(() => { fetchTables(selectedDb); }, [selectedDb]);

  const fetchTables = async (dbName: string = 'main') => {
    try {
      setLoading(true);
      const dbRes = await axios.get(`${API_BASE}/databases`);
      setDatabases(dbRes.data);
      const res = await axios.get(`${API_BASE}/tables?db=${dbName}`);
      setTables(res.data);
    } catch (err) {
      console.error('Erreur lecture données:', err);
    } finally {
      setLoading(false);
    }
  };

  const runQuery = async (customQuery?: string) => {
    const finalQuery = customQuery || query;
    if (!finalQuery.trim()) return;

    setQueryError(null);
    setLoading(true);
    try {
      const res = await axios.post(`${API_BASE}/query`, { sql: finalQuery, expertMode: isExpertMode });
      setQueryResult(res.data);
      if (customQuery) setQuery(customQuery);

      setTimeout(() => {
        resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 100);
    } catch (err: any) {
      setQueryError(err.response?.data?.message || err.message);
      setQueryResult(null);
    } finally {
      setLoading(false);
    }
  };

  const handleTableClick = async (tableName: string) => {
    setSelectedTable(tableName);
    setShowTables(false);
    const q = `SELECT * FROM "${tableName}" LIMIT 100`;
    runQuery(q);
  };

  const exportCSV = (data: any[]) => {
    if (!data || data.length === 0) return;
    const headers = Object.keys(data[0]);
    const csvContent = [
      headers.join(','),
      ...data.map(row => headers.map(h => {
        const val = row[h];
        return typeof val === 'string' ? `"${val.replace(/"/g, '""')}"` : val;
      }).join(','))
    ].join('\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `query_export_${new Date().getTime()}.csv`;
    link.click();
  };

  const visibleTables = tables.filter(t => t.name.toLowerCase().includes(tableFilter.toLowerCase()));
  const cols = Object.keys(queryResult?.records[0] || {});

  return (
    <div className="space-y-3 sm:space-y-4 animate-in fade-in duration-300">
      <PageHeader icon={Database} title="SQL Explorer" subtitle="Consultation des bases SQLite de l'APM." />

      <div className="grid md:grid-cols-[15rem_minmax(0,1fr)] gap-3 sm:gap-4 items-start">
        {/* Explorateur : bases et tables */}
        <aside className="bg-white rounded-lg border border-slate-200 md:sticky md:top-0">
          <div className="p-2.5 border-b border-slate-100 space-y-2">
            <label className="text-[10px] font-black text-slate-500 uppercase tracking-wide">Base</label>
            <div className="flex flex-wrap gap-1">
              {databases.map(d => (
                <button key={d.name} onClick={() => setSelectedDb(d.name)} title={d.file}
                  className={`text-xs font-bold px-2.5 py-1.5 rounded-md border truncate max-w-full ${selectedDb === d.name ? 'bg-blue-600 border-blue-600 text-white' : 'border-slate-300 text-slate-600 hover:bg-slate-50'}`}>
                  {d.name}
                </button>
              ))}
            </div>
          </div>
          <button onClick={() => setShowTables(s => !s)} className="md:hidden w-full px-3 py-2.5 flex items-center justify-between text-xs font-bold text-slate-700">
            <span className="flex items-center gap-1.5 min-w-0"><Table2 size={14} className="text-blue-600" /> <span className="truncate">{selectedTable || 'Tables & vues'}</span> <span className="text-slate-400">{tables.length}</span></span>
            <ChevronDown size={15} className={`transition-transform ${showTables ? 'rotate-180' : ''}`} />
          </button>
          <div className={`${showTables ? 'block' : 'hidden'} md:block border-t md:border-t-0 border-slate-100`}>
            <div className="p-2 pb-1">
              <p className="hidden md:block text-[10px] font-black text-slate-500 uppercase tracking-wide mb-1.5">Tables & vues <span className="text-slate-400">{tables.length}</span></p>
              <div className="relative">
                <Search size={13} className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-400" />
                <input value={tableFilter} onChange={e => setTableFilter(e.target.value)} placeholder="Filtrer…" className="w-full text-xs border border-slate-300 rounded-md pl-7 pr-2 py-1.5 outline-none focus:border-blue-500" />
              </div>
            </div>
            <div className="max-h-64 md:max-h-[calc(100vh-18rem)] overflow-y-auto p-1">
              {visibleTables.map(t => (
                <button key={t.name} onClick={() => handleTableClick(t.name)}
                  className={`w-full flex items-center gap-2 px-2 py-1.5 rounded text-xs text-left ${selectedTable === t.name ? 'bg-blue-50 text-blue-700 font-bold' : 'text-slate-600 hover:bg-slate-50'}`}>
                  <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${t.type === 'view' ? 'bg-violet-400' : 'bg-blue-400'}`} />
                  <span className="truncate" title={t.name}>{t.name}</span>
                  {t.type === 'view' && <span className="ml-auto text-[9px] font-black text-violet-500 uppercase">vue</span>}
                </button>
              ))}
              {visibleTables.length === 0 && <p className="text-[11px] text-slate-400 italic px-2 py-3 text-center">Aucune table</p>}
            </div>
          </div>
        </aside>

        <div className="space-y-3 sm:space-y-4 min-w-0">
          {/* Console */}
          <div className="bg-white rounded-lg border border-slate-200">
            <div className="px-3 py-2 border-b border-slate-100 flex items-center gap-2 flex-wrap">
              <h3 className="text-sm font-black text-slate-900 flex items-center gap-2 flex-1 whitespace-nowrap"><Terminal size={15} className="text-blue-600" /> Console SQL</h3>
              <button onClick={() => setIsConsoleExpanded(!isConsoleExpanded)} className="p-1.5 text-slate-400 hover:text-slate-900 hover:bg-slate-100 rounded" title="Agrandir/Réduire">
                {isConsoleExpanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
              </button>
              <button onClick={() => setQuery('')} className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded" title="Effacer"><Trash2 size={15} /></button>
              <button
                onClick={() => setIsExpertMode(!isExpertMode)}
                className={`text-xs font-bold px-2.5 py-1.5 rounded-md border flex items-center gap-1.5 ${isExpertMode ? 'bg-amber-50 text-amber-800 border-amber-300' : 'text-slate-600 border-slate-300 hover:bg-slate-50'}`}
                title="Mode Expert (DROP, TRUNCATE, UPDATE, INSERT)"
              >
                {isExpertMode ? <ShieldAlert size={13} /> : <ShieldCheck size={13} />} {isExpertMode ? 'Expert actif' : 'Mode standard'}
              </button>
              <Button variant="primary" icon={Play} loading={loading} onClick={() => runQuery()} disabled={!query.trim()}>Exécuter</Button>
            </div>
            <div className="p-2.5">
              <textarea
                className={`w-full p-3 bg-slate-950 text-emerald-400 font-mono text-xs sm:text-sm rounded-md outline-none resize-y block ${isConsoleExpanded ? 'h-[55vh]' : 'h-36'}`}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); runQuery(); } }}
                placeholder="SELECT * FROM messages WHERE code LIKE '%login%'"
                spellCheck={false}
              />
              <p className="text-[10px] text-slate-400 mt-1 hidden sm:block">Ctrl + Entrée pour exécuter{isExpertMode && <span className="text-amber-700 font-bold"> · mode expert : les requêtes de modification sont autorisées</span>}</p>
            </div>
          </div>

          {/* Résultats */}
          <div ref={resultsRef} className="scroll-mt-4">
            {queryError ? (
              <Notice tone="error"><b>Erreur SQL</b><p className="mt-0.5 break-words font-mono text-[11px]">{queryError}</p></Notice>
            ) : queryResult ? (
              <div className="bg-white rounded-lg border border-slate-200 overflow-hidden">
                <div className="px-3 py-2 border-b border-slate-100 flex items-center gap-2 flex-wrap">
                  <Badge tone="emerald"><CheckCircle2 size={11} /> {queryResult.count} ligne{(queryResult.count || 0) > 1 ? 's' : ''}</Badge>
                  <Badge tone="slate"><Timer size={11} /> {queryResult.executionTime} ms</Badge>
                  <span className="flex-1" />
                  <Button icon={Download} onClick={() => exportCSV(queryResult.records)} disabled={!queryResult.records.length}>Export CSV</Button>
                </div>
                {queryResult.records.length === 0 ? (
                  <p className="p-6 text-center text-xs text-slate-400 italic">Requête exécutée, aucune ligne retournée.</p>
                ) : (<>
                  {/* Ordinateur : tableau défilant dans son cadre */}
                  <div className="hidden md:block overflow-auto max-h-[65vh]">
                    <table data-desktop-only className="w-full text-left text-xs">
                      <thead className="bg-slate-50 sticky top-0 z-[1]">
                        <tr>
                          {cols.map(col => <th key={col} className="px-3 py-2 text-[10px] font-black text-slate-500 uppercase tracking-wide whitespace-nowrap border-b border-slate-200">{col}</th>)}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {queryResult.records.map((row, i) => (
                          <tr key={i} className="hover:bg-slate-50">
                            {Object.values(row).map((val: any, j) => (
                              <td key={j} className="px-3 py-1.5 text-slate-700 max-w-[260px] truncate" title={val === null ? 'NULL' : String(val)}>{cell(val)}</td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {/* Smartphone : une fiche par ligne */}
                  <div className="md:hidden divide-y divide-slate-100">
                    {queryResult.records.map((row, i) => (
                      <dl key={i} className="px-3 py-2 text-xs space-y-0.5">
                        {Object.entries(row).map(([k, val]) => (
                          <div key={k} className="flex gap-2 min-w-0">
                            <dt className="text-[10px] font-black text-slate-400 uppercase shrink-0 w-24 truncate pt-px" title={k}>{k}</dt>
                            <dd className="text-slate-700 break-all min-w-0 flex-1">{cell(val)}</dd>
                          </div>
                        ))}
                      </dl>
                    ))}
                  </div>
                </>)}
              </div>
            ) : (
              <div className="bg-white rounded-lg border border-dashed border-slate-300 py-10 flex flex-col items-center gap-2 text-slate-400 text-xs">
                <Search size={26} className="opacity-40" />
                Aucun résultat à afficher : choisissez une table ou exécutez une requête.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default AdminSQL;
