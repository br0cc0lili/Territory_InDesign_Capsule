import subprocess, sys
G=sys.argv[1]
def git(*a): return subprocess.run(["git","--git-dir",G,*a],capture_output=True,text=True).stdout.strip()
B=git("for-each-ref","--format=%(refname:short)","refs/heads").split("\n")
anc=lambda a,b: subprocess.run(["git","--git-dir",G,"merge-base","--is-ancestor",a,b]).returncode==0
for b in B:
    uniq=git("rev-list","--count","refs/heads/"+b,*["^refs/heads/"+o for o in B if o!=b])
    cont=[o for o in B if o!=b and anc("refs/heads/"+b,"refs/heads/"+o)]
    root=git("rev-list","--max-parents=0","refs/heads/"+b).split("\n")[-1][:7]
    ahead=git("rev-list","--count","refs/heads/"+b,"^refs/heads/main") if root==git("rev-list","--max-parents=0","refs/heads/main").split("\n")[-1][:7] else "n/a"
    info=git("log","-1","--format=%h|%ad|%s","--date=short","refs/heads/"+b)
    print(f"{b}|{info[:100]}|root={root}|aheadMain={ahead}|uniq={uniq}|in={len(cont)}:{','.join(cont)[:160]}")
