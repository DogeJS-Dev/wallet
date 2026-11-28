# Serves the site the way Bunny CDN does: unknown types (.mjs included) as application/octet-stream.
import http.server,sys,functools
class H(http.server.SimpleHTTPRequestHandler):
    extensions_map={'.html':'text/html','.js':'application/javascript','.css':'text/css','.json':'application/json','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp','.gif':'image/gif','.ico':'image/x-icon','.webmanifest':'application/manifest+json','.txt':'text/plain','.xml':'application/xml','.woff2':'font/woff2','':'application/octet-stream'}
    def guess_type(self,p):
        import os; return self.extensions_map.get(os.path.splitext(p)[1].lower(),'application/octet-stream')
    def log_message(self,*a): pass
http.server.ThreadingHTTPServer(('127.0.0.1',int(sys.argv[2])),functools.partial(H,directory=sys.argv[1])).serve_forever()
