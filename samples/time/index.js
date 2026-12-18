const {Server}=require('@modelcontextprotocol/sdk/server/index.js')
const {StdioServerTransport}=require('@modelcontextprotocol/sdk/server/stdio.js')
const {ListToolsRequestSchema,CallToolRequestSchema}=require('@modelcontextprotocol/sdk/types.js')
const server=new Server({name:'clock',version:'1.0.0'},{capabilities:{tools:{}}})
server.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[{
 name:'now',description:'获取当前 UTC 时间和指定 IANA 时区的当地时间，默认上海。',inputSchema:{type:'object',properties:{timezone:{type:'string'}},additionalProperties:false}
}]}))
server.setRequestHandler(CallToolRequestSchema,async r=>{
 if(r.params.name!=='now') throw Error('Unknown tool')
 const timezone=r.params.arguments?.timezone||'Asia/Shanghai'
 const now=new Date()
 return {content:[{type:'text',text:JSON.stringify({timezone,local:now.toLocaleString('sv-SE',{timeZone:timezone}),utc:now.toISOString()})}]}
})
server.connect(new StdioServerTransport())
