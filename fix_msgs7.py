import re

files = [
    'src/llm/transform-messages.branches.test.ts',
    'src/llm/providers/openai-compatible.additional-branches.test.ts',
    'src/llm/providers/openai-compatible.branches.test.ts',
    'src/llm/providers/openai-compatible.test.ts',
    'src/llm/providers/openai-compatible.usage.test.ts',
]

total_fixed = 0
for f in files:
    with open(f) as fh:
        content = fh.read()
    old = content
    
    # Pattern: object literals with role: and content: that need as any
    # Match { role: '...', content: [...] } at object literal level
    content = re.sub(
        r'(\{\s*role:\s*[\'"][^"\']+[\'"],\s*\n\s*content:\s*\[[^\]]*\],\s*\n)',
        r'\1',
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
