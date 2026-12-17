// Offline provider for testing the app without any key or network. Output is obviously fake.
// QA verdicts are derived from the posts it is given, so tests can see both approve and revise.
function qaFor(user) {
  const m = user.match(/<posts>\n([\s\S]*?)\n<\/posts>/);
  let posts = []; try { posts = m ? JSON.parse(m[1]) : []; } catch {}
  return posts.map((p, i) => {
    const issues = [];
    if (!p.cta) issues.push('MOCK: no call to action');
    if (String(p.caption || '').length < 20) issues.push('MOCK: caption is too short to carry a message');
    const bad = issues.length > 0;
    return { index: i, score: bad ? 5 : 8, verdict: bad ? 'revise' : 'approve', issues, suggestion: bad ? 'MOCK suggestion: expand the caption and add a call to action' : '' };
  });
}
export function mock() {
  return {
    name: 'mock', model: 'mock-1',
    async complete({ user }) {
      if (/TASK:GROWTH/.test(user)) return JSON.stringify({ summary: 'MOCK growth plan.', strategies: [{ title: 'MOCK strategy' }], plan: { d30: [{ task: 'MOCK task' }] } });
      if (/TASK:QA/.test(user)) return JSON.stringify({ results: qaFor(user) });
      const plats = (user.match(/PLATFORMS: (.*)/) || [, 'instagram'])[1].split(',').map(s => s.trim());
      return JSON.stringify({ strategy_summary: 'MOCK strategy. Replace the provider to get real output.',
        posts: Array.from({ length: 7 }, (_, i) => ({ day: i + 1, platform: plats[i % plats.length], format: 'Image post', pillar: 'Product and offers', objective: 'Engagement',
          hook: `MOCK hook ${i + 1}`, caption: `MOCK caption for day ${i + 1}.`, cta: 'Message us.', hashtags: ['#mock', '#orbit'], visual_brief: 'MOCK: product photo on a plain background', video_script: '', best_time: 'Weekdays 18:00', rationale: 'MOCK rationale' })) });
    },
  };
}
