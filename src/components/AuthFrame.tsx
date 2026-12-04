import React from 'react'
import { brand } from '../config/brand'

/**
 * The frame of the sign-in screen -- the dark panel on the left, the white
 * column on the right with its badge on top and its footer below -- taken out
 * of `src/pages/Login.tsx` as it was, so that the screens a person reaches from
 * a mail link ("Postavite lozinku", "Ovaj link ne može da se koristi") look
 * like the sign-in screen and add no visual language of their own. The app's
 * and the company's names come from `src/config/brand.ts`, as before.
 */
export default function AuthFrame({ children }: { children: React.ReactNode }) {
  return (
    <div style={authStyles.root}>
      <div style={authStyles.left} data-theme="dark">
        <div style={authStyles.logoWrap}>
          <svg width="36" height="36" viewBox="0 0 36 36" fill="none">
            <polygon points="18,2 34,30 2,30" fill="none" style={{ stroke: 'var(--entity-constel)' }} strokeWidth="1.5"/>
            <circle cx="18" cy="2" r="2" style={{ fill: 'var(--entity-constel)' }}/>
            <circle cx="34" cy="30" r="2" style={{ fill: 'var(--mint)' }}/>
            <circle cx="2" cy="30" r="2" style={{ fill: 'var(--logo-dot)' }}/>
          </svg>
          <div>
            <div style={authStyles.logoText}>{brand.logo[0]}<span style={authStyles.logoAccent}>{brand.logo[1]}</span></div>
            <div style={authStyles.logoSub}>{brand.companyShort}</div>
          </div>
        </div>
        <div style={authStyles.heroWrap}>
          <div style={authStyles.heroTitle}>Pratite<br/>finansije <span style={authStyles.heroAccent}>jasno</span><br/>i na vreme.</div>
          <div style={authStyles.heroDesc}>{brand.tagline}</div>
        </div>
      </div>

      <div style={authStyles.right}>
        <div style={authStyles.badge}>
          <div style={authStyles.badgeDot}/>
          {brand.companyShort}
        </div>

        {children}

        <div style={authStyles.footer}>
          <span style={authStyles.version}>v1.0.0 — {brand.appName}</span>
          <span style={authStyles.secure}>
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" style={{marginRight:4}}>
              <path d="M6 1L10 3V6.5C10 8.5 8 10.5 6 11C4 10.5 2 8.5 2 6.5V3L6 1Z" style={{ stroke: 'var(--entity-constel)' }} strokeWidth="1" fill="none"/>
              <path d="M4 6L5.5 7.5L8 4.5" style={{ stroke: 'var(--entity-constel)' }} strokeWidth="1" strokeLinecap="round"/>
            </svg>
            Zaštićena veza
          </span>
        </div>
      </div>
    </div>
  )
}

export const authStyles: Record<string, React.CSSProperties> = {
  root: { display:'flex', minHeight:'100vh', fontFamily:'system-ui,sans-serif' },
  left: { width:'45%', background:'var(--auth-hero-bg)', display:'flex', flexDirection:'column', justifyContent:'space-between', padding:'3rem 2.5rem' },
  logoWrap: { display:'flex', alignItems:'center', gap:'10px' },
  logoText: { fontFamily:'Georgia,serif', fontSize:'22px', fontWeight:'500', color:'var(--text-max)', letterSpacing:'0.02em' },
  logoAccent: { color:'var(--entity-constel)' },
  logoSub: { fontSize:'10px', color:'var(--ink-a40)', textTransform:'uppercase', letterSpacing:'0.12em', marginTop:'2px' },
  heroWrap: { flex:1, display:'flex', flexDirection:'column', justifyContent:'center', padding:'2rem 0' },
  heroTitle: { fontFamily:'Georgia,serif', fontSize:'32px', fontWeight:'400', color:'var(--text-max)', lineHeight:1.3, marginBottom:'1rem' },
  heroAccent: { color:'var(--entity-constel)' },
  heroDesc: { fontSize:'13px', color:'var(--ink-a45)', lineHeight:1.7, fontWeight:'300', maxWidth:'260px' },
  right: { width:'55%', background:'var(--white)', display:'flex', flexDirection:'column', justifyContent:'center', padding:'3rem 3.5rem' },
  badge: { display:'inline-flex', alignItems:'center', gap:'6px', background:'var(--chip-green-bg)', color:'var(--chip-green-fg-2)', fontSize:'11px', fontWeight:'500', padding:'4px 12px', borderRadius:'20px', letterSpacing:'0.06em', textTransform:'uppercase', marginBottom:'1.5rem', width:'fit-content' },
  badgeDot: { width:'6px', height:'6px', borderRadius:'50%', background:'var(--entity-constel)' },
  formTitle: { fontFamily:'Georgia,serif', fontSize:'26px', fontWeight:'400', color:'var(--neutral-900)', marginBottom:'0.4rem' },
  formSub: { fontSize:'13px', color:'var(--neutral-500)', marginBottom:'2rem', fontWeight:'300' },
  errorBox: { background:'var(--chip-red-bg)', border:'0.5px solid var(--chip-red-border)', borderRadius:'8px', padding:'10px 14px', fontSize:'13px', color:'var(--chip-red-fg)', marginBottom:'1rem' },
  fieldGroup: { marginBottom:'1rem' },
  label: { display:'block', fontSize:'11px', fontWeight:'500', color:'var(--neutral-500)', textTransform:'uppercase', letterSpacing:'0.08em', marginBottom:'6px' },
  input: { width:'100%', border:'0.5px solid var(--neutral-200)', borderRadius:'8px', padding:'10px 14px', fontFamily:'system-ui,sans-serif', fontSize:'14px', color:'var(--neutral-900)', background:'var(--white)', outline:'none', boxSizing:'border-box' },
  pwWrap: { position:'relative' },
  pwBtn: { position:'absolute', right:'12px', top:'50%', transform:'translateY(-50%)', background:'none', border:'none', cursor:'pointer', color:'var(--neutral-500)', fontSize:'13px', padding:'2px' },
  submitBtn: { width:'100%', background:'var(--entity-constel)', color:'var(--white)', border:'none', borderRadius:'8px', padding:'12px', fontFamily:'system-ui,sans-serif', fontSize:'14px', fontWeight:'500', cursor:'pointer', marginTop:'1rem', letterSpacing:'0.02em' },
  footer: { marginTop:'1.5rem', display:'flex', alignItems:'center', justifyContent:'space-between' },
  version: { fontSize:'11px', color:'var(--neutral-400)' },
  secure: { display:'flex', alignItems:'center', fontSize:'11px', color:'var(--neutral-400)' },

  // Added for the screens reached from a mail link, in the same palette.
  // A heading element carries the form title's look, with no margin of its own.
  heading: { fontFamily:'Georgia,serif', fontSize:'26px', fontWeight:'400', color:'var(--neutral-900)', margin:'0 0 0.4rem', outline:'none' },
  subheading: { fontFamily:'Georgia,serif', fontSize:'19px', fontWeight:'400', color:'var(--neutral-900)', margin:'1.5rem 0 0.75rem', outline:'none' },
  text: { fontSize:'13px', color:'var(--neutral-600)', lineHeight:1.6, margin:'0 0 0.9rem' },
  hint: { fontSize:'12px', color:'var(--neutral-500)', margin:'-0.4rem 0 0.25rem' },
  // The status box: the badge's green, with a word in it -- never colour alone.
  statusBox: { background:'var(--chip-green-bg)', border:'0.5px solid var(--chip-green-border)', borderRadius:'8px', padding:'10px 14px', fontSize:'13px', color:'var(--chip-green-fg-2)', lineHeight:1.5, marginBottom:'1rem' },
  // A quiet control: underlined text, so it reads as a control without colour.
  quietBtn: { background:'none', border:'none', padding:0, cursor:'pointer', color:'var(--chip-green-fg-2)', fontSize:'13px', fontFamily:'system-ui,sans-serif', textDecoration:'underline', textUnderlineOffset:'3px' },
  quietRow: { marginTop:'1rem' },
}
