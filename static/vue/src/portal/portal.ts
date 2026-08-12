import { mountPortalApp } from './mount'
import './style.css'

const el = document.getElementById('mv-setup') ?? document.getElementById('mv-login')
if (el) mountPortalApp(el)
