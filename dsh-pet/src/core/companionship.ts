import { clampMood, MOOD_DEFAULT } from './settings';

export interface Bond {
  energy:number;
  firstDay:number;
  absence:number;
  lastTouch:number;
  hours:number[];
  mood: number;
  points: number;
  days: number;
  lastDay: number;
  interactions: number;
  codingMs: number;
  tasks: number;
}

export function restoreBond(raw?: Partial<Bond>): Bond {
  const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;
  return {
    mood: typeof raw?.mood === 'number' && Number.isFinite(raw.mood) ? clampMood(raw.mood) : MOOD_DEFAULT,
    energy: typeof raw?.energy==='number'?clampMood(raw.energy):100,
    firstDay:count(raw?.firstDay)||count(raw?.lastDay),absence:count(raw?.absence),lastTouch:count(raw?.lastTouch),
    hours:Array.from({length:24},(_,i)=>count(raw?.hours?.[i])),
    points: count(raw?.points), days: count(raw?.days), lastDay: count(raw?.lastDay),
    interactions: count(raw?.interactions), codingMs: count(raw?.codingMs), tasks: count(raw?.tasks)
  };
}

export function visit(b: Bond, now: number, offset: number): boolean {
  const day = Math.floor((now - offset * 60000) / 86400000);
  if (day <= b.lastDay) return false;
  b.absence=b.lastDay ? day-b.lastDay : 0;
  if(!b.firstDay) b.firstDay=day;
  b.lastDay = day;
  b.days++;
  return true;
}

export function feeling(b:Bond, now=Date.now()){
  return b.energy<25?'疲倦':b.mood<35?'委屈':b.mood>=90?'兴奋':b.lastTouch && now-b.lastTouch>3600000?'无聊':b.mood>=65?'开心':'平静';
}
export function care(b: Bond, delta: number,offset=0): void {
  b.lastTouch=Date.now();
  b.hours[new Date(b.lastTouch-offset*60000).getUTCHours()]++;
  b.energy=clampMood(b.energy+(delta>1?5:1));
  b.mood = clampMood(b.mood + delta);
  b.interactions++;
  b.points += delta === 1 ? 1 : 3;
}

export function milestones(b: Bond) {
  const level = 1 + Math.floor(b.points / 30);
  const title = level >= 10 ? '心有灵犀' : level >= 5 ? '默契搭档' : level >= 2 ? '熟悉的朋友' : '初相识';
  const badges: string[] = [];
  if (b.interactions) badges.push('初次互动');
  if (b.interactions >= 100) badges.push('百次回应');
  if (b.days >= 7) badges.push('相伴七日');
  if (b.days >= 30) badges.push('相伴一月');
  if (b.tasks) badges.push('首次协作');
  if (b.tasks >= 100) badges.push('百项挑战');
  if (b.codingMs >= 3600000) badges.push('专注一小时');
  if (level >= 5) badges.push('默契搭档');
  return { level, title, badges, progress: b.points % 30 };
}

export function bondLine(b: Bond, kind: string, name: string): string {
  if (b.points < 30) return '';
  const close = b.points >= 120;
  if (kind === 'headpat') return close ? '一摸就知道是你，今天也要一起写代码哦。' : `${name}记得你摸头的感觉啦。`;
  if (kind === 'feed') return close ? '还是老规矩，最后一口留给你。' : '你已经知道我喜欢什么点心啦！';
  if (kind === 'cheer') return close ? `我们一起完成了${b.tasks}个任务，这次也行。` : '和你一起想办法，难题也没那么可怕啦。';
  return '';
}
