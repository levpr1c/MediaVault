"""Auth Blueprint: login, logout, set_password, change_username, auth_status.

Экспорт: auth_bp
"""

import json

from flask import Blueprint, jsonify, session, request
from werkzeug.security import generate_password_hash, check_password_hash

from ..auth import _has_users, auth_required, api_error_handler
from ..database import get_db

auth_bp = Blueprint('auth_bp', __name__)


@auth_bp.route('/api/auth_status', methods=['GET'])
@api_error_handler
def api_auth_status():
    if not _has_users():
        return jsonify({'authenticated': True, 'password_set': False})
    return jsonify({'authenticated': bool(session.get('authenticated')), 'password_set': True,
                    'username': session.get('username') if session.get('authenticated') else None})


@auth_bp.route('/api/login', methods=['POST'])
@api_error_handler
def api_login():
    data = request.get_json()
    if data is None:
        return jsonify({'error': 'no data'}), 400
    if not _has_users():
        return jsonify({'error': 'no_users'}), 400
    username = data.get('username', '').strip().lower()
    password = data.get('password', '')
    try:
        db = get_db()
        row = db.execute('SELECT id, username, password_hash, role FROM users WHERE username = ?', [username]).fetchone()
        db.close()
        if row and check_password_hash(row[2], password):
            session['authenticated'] = True
            session.permanent = True
            session['user_id'] = row[0]
            session['username'] = row[1]
            session['role'] = row[3]
            return jsonify({'ok': True})
    except Exception:
        pass
    return jsonify({'error': 'wrong_credentials'}), 401


@auth_bp.route('/api/logout', methods=['POST'])
@api_error_handler
def api_logout():
    session.clear()
    return jsonify({'ok': True})


@auth_bp.route('/api/set_password', methods=['POST'])
@auth_required
@api_error_handler
def api_set_password():
    data = request.get_json()
    if data is None:
        return jsonify({'error': 'no data'}), 400
    password = data.get('password', '')
    if len(password) < 4:
        return jsonify({'error': 'password_too_short'}), 400
    try:
        db = get_db()
        db.execute('UPDATE users SET password_hash = ? WHERE id = ?',
                   [generate_password_hash(password), session['user_id']])
        db.commit()
        db.close()
        return jsonify({'ok': True})
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@auth_bp.route('/api/account/change_username', methods=['POST'])
@auth_required
@api_error_handler
def api_account_change_username():
    data = request.get_json()
    if data is None:
        return jsonify({'error': 'no data'}), 400
    username = data.get('username', '').strip()
    password = data.get('password', '')
    if not username:
        return jsonify({'error': 'invalid_input'}), 400
    try:
        db = get_db()
        row = db.execute('SELECT password_hash FROM users WHERE id = ?', [session['user_id']]).fetchone()
        if not row:
            db.close()
            return jsonify({'error': 'user_not_found'}), 404
        if not check_password_hash(row[0], password):
            db.close()
            return jsonify({'error': 'wrong_password'}), 403
        db.execute('UPDATE users SET username = ? WHERE id = ?', [username, session['user_id']])
        db.commit()
        db.close()
        session['username'] = username
        return jsonify({'ok': True})
    except Exception as e:
        return jsonify({'error': str(e)}), 500
