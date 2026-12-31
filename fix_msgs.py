import re

files = [
    'src/llm/providers/openai-compatible.additional-branches.test.ts',
    'src/llm/providers/openai-compatible.branches.test.ts',
    'src/llm/providers/openai-compatible.test.ts',
    'src/llm/providers/openai-compatible.usage.test.ts',
    'src/llm/transform-messages.branches.test.ts',
]

total_fixed = 0
for f in files:
    with open(f, 'r') as fh:
        content = fh.read()
    
    old = content
    
    # Pattern: object literals with role:'assistant', content:[...], provider:'openai', api:'openai', model:'gpt-4'
    content = re.sub(
        r'(\{\s*role:\s*[\'"]assistant[\'"],\s*\n\s*content:\s*\[\{[^\}]*\],\s*\n\s*provider:\s*[\'"]openai[\'"],\s*\n\s*api:\s*[\'"]openai[\'"],\s*\n\s*model:\s*[\'"]gpt-4[\'"],\s*\})',
        r'\1 as any',
        content
    )
    
    if content != old:
        with open(f, 'w') as fh:
            fh.write(content)
        print(f'Fixed {f}')
    else:
        print(f'No changes in {f}')
    total_fixed += 1

print(f'Total processed: {total_fixed}')