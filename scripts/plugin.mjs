import { resolve } from 'node:path'
import { readPlugin, writeMarketplace } from '../apps/mcp/marketplace.ts'

const root = resolve('dist/symbia-marketplace')
writeMarketplace(root, resolve('apps/mcp/dist/index.js'), readPlugin(), true)
console.log(root)
