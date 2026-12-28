type EventKind = 'runStarted' | 'toolStarted' | 'toolFinished' | 'runFinished';

interface Run {
  active: Map<string, string>;
  finished: Set<string>;
  sequence: number;
  since: number;
  number: number;
}

export class RunTracker {
  private runs = new Map<string, Run>();
  private ended = new Set<string>();
  private counts = { success: 0, error: 0, cancelled: 0 };
  private startedAt = 0;
  private serial = 0;

  live() {
    return [...this.runs.values()].map(r=>({number:r.number,since:r.since,busy:r.active.size,calls:r.finished.size+r.active.size}));
  }
  private calls=0;
  private errors=0;
  private recovering=false;

  isActive(runId: string, sessionId: string): boolean {
    return this.runs.has(runId ? `run:${runId}` : `session:${sessionId}`);
  }

  clear(): void {
    this.runs.clear();
    this.ended.clear();
  }

  update(kind: EventKind, runId: string, sessionId: string, callId: string, toolName: string, status = '') {
    const key = runId ? `run:${runId}` : `session:${sessionId}`;
    if (!runId && kind === 'runStarted') this.ended.delete(key);
    if (this.ended.has(key)) return null;
    const run = this.runs.get(key);
    if (kind === 'runFinished') {
      this.ended.add(key);
      if (this.ended.size > 256) this.ended.delete(this.ended.values().next().value!);
      if (!this.runs.delete(key)) return null;
      this.counts[status === 'success' || status === 'error' ? status : 'cancelled']++;
    } else if (kind === 'toolFinished') {
      if (!run) return null;
      const id = callId || run.active.keys().next().value;
      if (!id) return null;
      if (!run.active.delete(id)) return null;
      run.finished.add(id);
    } else {
      if (run && kind === 'runStarted') return null;
      const next = run ?? { active: new Map<string, string>(), finished: new Set<string>(), sequence: 0, since:Date.now(), number:++this.serial };
      if (kind === 'toolStarted') {
        const id = callId || `anonymous:${++next.sequence}`;
        if (next.active.has(id) || next.finished.has(id)) return null;
        next.active.set(id, toolName);
      }
      if (!this.runs.size) {
        this.counts = { success: 0, error: 0, cancelled: 0 };
        this.startedAt = Date.now();
        this.calls=this.errors=0;this.recovering=false;
      }
      this.runs.set(key, next);
    }
    if(kind==='toolStarted') this.calls++;
    const recovered=this.recovering && kind==='toolFinished' && status==='success';
    if(recovered) this.recovering=false;
    if(kind==='toolFinished' && status==='error'){this.errors++;this.recovering=true;}
    const activeNames: string[] = [];
    let toolsActive = 0;
    let tool = '';
    for (const current of this.runs.values()) {
      toolsActive += current.active.size;
      for (const name of current.active.values()) { tool = name; activeNames.push(name); }
    }
    const { success, error, cancelled } = this.counts;
    const summary = success + error + cancelled > 1 ? `${success + error + cancelled} 个任务 · ${success} 成功 · ${error} 失败${cancelled ? ` · ${cancelled} 取消` : ''}` : '';
    return { activeNames, endedRun: kind==='runFinished' && run ? {number:run.number,since:run.since,calls:run.finished.size+run.active.size}:null, calls:this.calls,errors:this.errors,recovered,parallel:this.runs.size, runActive: this.runs.size > 0, toolsActive, tool, summary, startedAt: this.startedAt,
      outcome: error ? 'error' as const : success ? 'success' as const : 'cancelled' as const };
  }
}
