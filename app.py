from fastapi import FastAPI, WebSocket, WebSocketDisconnect, Request
from fastapi.responses import HTMLResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
import redis
import json
import time
from datetime import datetime
from typing import List
import asyncio
import logging

# Configure logging
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

app = FastAPI()

# Mount static files
app.mount("/static", StaticFiles(directory="static"), name="static")

# Templates
templates = Jinja2Templates(directory="templates")

# Redis connection
import os
redis_host = os.getenv('REDIS_HOST', 'localhost')
redis_port = int(os.getenv('REDIS_PORT', 6379))
r = redis.Redis(host=redis_host, port=redis_port, db=0, decode_responses=True)

# WebSocket connection manager
class ConnectionManager:
    def __init__(self):
        self.active_connections: List[WebSocket] = []

    async def connect(self, websocket: WebSocket):
        await websocket.accept()
        self.active_connections.append(websocket)

    def disconnect(self, websocket: WebSocket):
        self.active_connections.remove(websocket)

    async def send_personal_message(self, message: str, websocket: WebSocket):
        await websocket.send_text(message)

    async def broadcast(self, message: str):
        for connection in self.active_connections:
            try:
                await connection.send_text(message)
            except:
                # Remove broken connections
                self.active_connections.remove(connection)

manager = ConnectionManager()

@app.get("/", response_class=HTMLResponse)
async def get_index(request: Request):
    return templates.TemplateResponse("index.html", {"request": request})

@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket):
    await manager.connect(websocket)
    try:
        while True:
            data = await websocket.receive_text()
            message = json.loads(data)
            
            if message['type'] == 'join_queue':
                await handle_join_queue(message['data'])
            elif message['type'] == 'leave_queue':
                await handle_leave_queue(message['data'])
            elif message['type'] == 'get_stats':
                await handle_get_stats(websocket)
                
    except WebSocketDisconnect:
        manager.disconnect(websocket)

async def handle_join_queue(data):
    user_id = data.get('user_id')
    name = data.get('name', 'Anonymous')
    people_ahead = data.get('people_ahead', 0)
    
    logger.info(f"User {user_id} ({name}) joining queue with {people_ahead} people ahead")
    
    # Store queue entry
    queue_entry = {
        'user_id': user_id,
        'name': name,
        'people_ahead': people_ahead,
        'join_time': time.time(),
        'status': 'waiting'
    }
    
    r.hset(f'queue:{user_id}', mapping=queue_entry)
    logger.info(f"Stored queue entry for {user_id}")
    
    # Broadcast update
    stats = get_queue_stats()
    await manager.broadcast(json.dumps({'type': 'queue_updated', 'data': stats}))
    logger.info(f"Broadcasted queue update after join")

async def handle_leave_queue(data):
    user_id = data.get('user_id')
    
    logger.info(f"User {user_id} leaving queue")
    
    # Get entry and calculate wait time
    entry = r.hgetall(f'queue:{user_id}')
    if entry:
        wait_time = time.time() - float(entry['join_time'])
        logger.info(f"User {user_id} ({entry['name']}) waited {wait_time:.1f} seconds")
        
        # Store completed wait time
        r.lpush('wait_times', wait_time)
        r.ltrim('wait_times', 0, 99)  # Keep last 100 entries
        
        # Store completed wait history with details
        history_entry = {
            'name': entry['name'],
            'wait_time': round(wait_time, 1),
            'completed_at': time.time(),
            'people_ahead': entry['people_ahead']
        }
        history_json = json.dumps(history_entry)
        r.lpush('wait_history', history_json)
        r.ltrim('wait_history', 0, 49)  # Keep last 50 entries
        logger.info(f"Stored history entry: {history_json}")
        
        # Remove from queue
        r.delete(f'queue:{user_id}')
        logger.info(f"Removed {user_id} from queue")
        
        # Broadcast update
        stats = get_queue_stats()
        logger.info(f"Broadcasting update with {len(stats['wait_history'])} history entries")
        await manager.broadcast(json.dumps({'type': 'queue_updated', 'data': stats}))
    else:
        logger.warning(f"No queue entry found for user {user_id}")

async def handle_get_stats(websocket: WebSocket):
    stats = get_queue_stats()
    await manager.send_personal_message(json.dumps({'type': 'queue_updated', 'data': stats}), websocket)

def get_queue_stats():
    # Get all queue entries
    queue_keys = r.keys('queue:*')
    current_queue = []
    most_recent_people_ahead = 0
    most_recent_join_time = 0
    
    for key in queue_keys:
        entry = r.hgetall(key)
        if entry:
            join_time = float(entry['join_time'])
            people_ahead = int(entry['people_ahead'])
            
            current_queue.append({
                'name': entry['name'],
                'people_ahead': people_ahead,
                'wait_time': time.time() - join_time
            })
            
            # Track the most recent entry
            if join_time > most_recent_join_time:
                most_recent_join_time = join_time
                most_recent_people_ahead = people_ahead
    
    # Calculate mean wait time from completed entries
    wait_times = r.lrange('wait_times', 0, -1)
    mean_wait_time = 0
    if wait_times:
        mean_wait_time = sum(float(t) for t in wait_times) / len(wait_times)
    
    # Get wait history
    history_data = r.lrange('wait_history', 0, -1)
    logger.info(f"Retrieved {len(history_data)} history entries from Redis")
    wait_history = []
    for entry in history_data:
        try:
            history_entry = json.loads(entry)
            # Format timestamp
            completed_time = datetime.fromtimestamp(history_entry['completed_at'])
            history_entry['completed_at_formatted'] = completed_time.strftime('%H:%M:%S')
            wait_history.append(history_entry)
        except Exception as e:
            logger.error(f"Error parsing history entry: {entry}, error: {e}")
            continue
    
    logger.info(f"Parsed {len(wait_history)} valid history entries")
    
    return {
        'current_queue': current_queue,
        'queue_length': most_recent_people_ahead,
        'mean_wait_time': round(mean_wait_time, 1),
        'total_completed': len(wait_times),
        'wait_history': wait_history
    }

if __name__ == '__main__':
    import uvicorn
    uvicorn.run(app, host='0.0.0.0', port=5000)
