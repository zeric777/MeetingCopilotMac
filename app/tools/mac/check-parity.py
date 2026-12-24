#!/usr/bin/env python3
from pathlib import Path
import hashlib,json,subprocess
root=Path(__file__).resolve().parents[2]
manifest=json.loads((root.parent/'docs/upstream-manifest.json').read_text())
tracked=list(manifest['files'])
missing=[p for p in tracked if not (root/p).is_file()]
assert not missing, 'Missing upstream files: '+repr(missing)
allowed={'src/components/StatusBar.tsx','src/components/TranscriptPanel.tsx','src/App.tsx','src/styles.css','src/components/AnswerSession.tsx','src/components/SettingsPanel.tsx','src/audio/micCapture.ts','src/i18n.tsx','src/onboarding/i18n.ts','src/onboarding/OnboardingApp.tsx','src/onboarding/steps/ProviderStep.tsx','src/onboarding/steps/ConnectionStep.tsx','src/onboarding/steps/CompleteStep.tsx'}
original_src=[p for p in tracked if p.startswith('src/')]
changed=[p for p in original_src if hashlib.sha256((root/p).read_bytes()).hexdigest()!=manifest['files'][p]]
assert set(changed)<=allowed, 'Unexpected renderer redesign: '+repr(set(changed)-allowed)
for path in ['src/onboarding/setup.css']:
    assert path not in changed,path
out=root.parent/'build/port-parity.json'
out.write_text(json.dumps({'upstreamCommit':manifest['commit'],'upstreamFiles':len([p for p in tracked if p]),'upstreamFilesMissing':missing,'originalRendererFiles':len(original_src),'unchangedRendererFiles':len(original_src)-len(changed),'platformRendererChanges':changed,'mainAndStylesByteIdentical':False,'authorizedUiChanges':'User requested three-column dual answers and Mac visibility/screenshot settings'},ensure_ascii=False,indent=2))
print('PASS upstream files retained; wizard styles identical; transcript answer-button change authorized; authorized three-column changes explicitly listed')
