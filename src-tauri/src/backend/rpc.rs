use std::{
    collections::HashMap,
    io::{self, BufRead, BufReader, Read, Write},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
        mpsc,
    },
    time::Duration,
};

use serde_json::{Value, json};

use super::{
    error::{Error, Result},
    process,
};

const MAX_FRAME: usize = 16 * 1024 * 1024;
pub(super) const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Clone, Copy)]
pub(super) enum Wire {
    CodexLines,
    JsonRpcLines,
    ContentLength,
}

struct Pending {
    closed: bool,
    requests: HashMap<u64, mpsc::Sender<Result<Value>>>,
}

type Waiting = Arc<Mutex<Pending>>;

#[derive(Clone)]
pub(super) struct Rpc(Arc<Connection>);

struct Connection {
    child: Mutex<Child>,
    input: Mutex<ChildStdin>,
    pending: Waiting,
    next_id: AtomicU64,
    wire: Wire,
}

impl Drop for Connection {
    fn drop(&mut self) {
        let child = self.child.get_mut().unwrap();
        let _ = child.kill();
        let _ = child.wait();
    }
}

pub(super) struct Call {
    id: u64,
    receiver: mpsc::Receiver<Result<Value>>,
    pending: Waiting,
}

impl Call {
    pub fn poll(&self) -> Option<Result<Value>> {
        match self.receiver.try_recv() {
            Ok(result) => Some(result),
            Err(mpsc::TryRecvError::Empty) => None,
            Err(mpsc::TryRecvError::Disconnected) => Some(Err(disconnected())),
        }
    }

    pub fn wait(&self, timeout: Duration) -> Result<Value> {
        self.receiver
            .recv_timeout(timeout)
            .map_err(|error| match error {
                mpsc::RecvTimeoutError::Timeout => {
                    Error::Runtime("The runtime request timed out.".into())
                }
                mpsc::RecvTimeoutError::Disconnected => disconnected(),
            })?
    }
}

impl Drop for Call {
    fn drop(&mut self) {
        self.pending.lock().unwrap().requests.remove(&self.id);
    }
}

impl Rpc {
    pub fn start(
        command: &mut Command,
        label: &str,
        wire: Wire,
    ) -> Result<(Self, mpsc::Receiver<Value>)> {
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        let mut child = process::spawn(command, label)?;
        let input = child.stdin.take().unwrap();
        let output = child.stdout.take().unwrap();
        let pending = Arc::new(Mutex::new(Pending {
            closed: false,
            requests: HashMap::new(),
        }));
        let (events, receiver) = mpsc::channel();
        let pending_read = pending.clone();
        std::thread::spawn(move || read_output(BufReader::new(output), wire, pending_read, events));
        let rpc = Self(Arc::new(Connection {
            child: Mutex::new(child),
            input: Mutex::new(input),
            pending,
            next_id: AtomicU64::new(1),
            wire,
        }));
        Ok((rpc, receiver))
    }

    pub fn begin(&self, method: &str, params: Value) -> Result<Call> {
        let id = self.0.next_id.fetch_add(1, Ordering::Relaxed);
        let (sender, receiver) = mpsc::channel();
        {
            let mut waiting = self.0.pending.lock().unwrap();
            if waiting.closed {
                return Err(disconnected());
            }
            waiting.requests.insert(id, sender);
        }
        let call = Call {
            id,
            receiver,
            pending: self.0.pending.clone(),
        };
        self.send(json!({ "id": id, "method": method, "params": params }))?;
        Ok(call)
    }

    pub fn request(&self, method: &str, params: Value) -> Result<Value> {
        self.begin(method, params)?.wait(REQUEST_TIMEOUT)
    }

    pub fn notify(&self, method: &str, params: Value) -> Result<()> {
        let mut message = json!({ "method": method });
        if !params.is_null() {
            message["params"] = params;
        }
        self.send(message)
    }

    pub fn respond(&self, id: Value, value: Value) -> Result<()> {
        self.send(json!({ "id": id, "result": value }))
    }

    pub fn unsupported(&self, id: Value) -> Result<()> {
        self.send(json!({
            "id": id,
            "error": { "code": -32601, "message": "Ela does not implement this request." }
        }))
    }

    pub fn close(&self) {
        let mut child = self.0.child.lock().unwrap();
        let _ = child.kill();
        let _ = child.wait();
    }

    fn send(&self, mut message: Value) -> Result<()> {
        if !matches!(self.0.wire, Wire::CodexLines) {
            message["jsonrpc"] = json!("2.0");
        }
        let data = serde_json::to_vec(&message)?;
        if data.len() > MAX_FRAME {
            return Err(Error::InvalidInput(
                "The request exceeds the runtime message limit.",
            ));
        }
        let mut input = self.0.input.lock().unwrap();
        if matches!(self.0.wire, Wire::ContentLength) {
            write!(input, "Content-Length: {}\r\n\r\n", data.len())?;
        }
        input.write_all(&data)?;
        if !matches!(self.0.wire, Wire::ContentLength) {
            input.write_all(b"\n")?;
        }
        input.flush()?;
        Ok(())
    }
}

fn read_output(
    mut output: impl BufRead,
    wire: Wire,
    pending: Waiting,
    events: mpsc::Sender<Value>,
) {
    while let Ok(Some(data)) = frame(&mut output, wire) {
        let Ok(message) = serde_json::from_slice::<Value>(&data) else {
            break;
        };
        if message.get("method").is_none() {
            let Some(id) = message["id"].as_u64() else {
                continue;
            };
            if let Some(waiter) = pending.lock().unwrap().requests.remove(&id) {
                let response = if let Some(error) = message.get("error") {
                    let description = error["message"].as_str().unwrap_or("Unknown RPC error.");
                    Err(Error::Runtime(description.to_owned()))
                } else if let Some(result) = message.get("result") {
                    Ok(result.clone())
                } else {
                    Err(Error::Runtime(
                        "The runtime returned a malformed response.".into(),
                    ))
                };
                let _ = waiter.send(response);
            }
        } else if events.send(message).is_err() {
            break;
        }
    }
    let mut waiting = pending.lock().unwrap();
    waiting.closed = true;
    for (_, waiter) in waiting.requests.drain() {
        let _ = waiter.send(Err(disconnected()));
    }
}

fn frame(input: &mut impl BufRead, wire: Wire) -> io::Result<Option<Vec<u8>>> {
    if !matches!(wire, Wire::ContentLength) {
        let mut line = Vec::new();
        input
            .take((MAX_FRAME + 1) as u64)
            .read_until(b'\n', &mut line)?;
        if line.is_empty() {
            return Ok(None);
        }
        if line.len() > MAX_FRAME || !line.ends_with(b"\n") {
            return Err(bad_frame());
        }
        return Ok(Some(line));
    }

    let mut length = None;
    for _ in 0..16 {
        let mut line = String::new();
        if input.take(1025).read_line(&mut line)? == 0 {
            if length.is_none() {
                return Ok(None);
            }
            return Err(bad_frame());
        }
        if line.len() > 1024 || !line.ends_with('\n') {
            return Err(bad_frame());
        }
        if line.trim().is_empty() {
            let size = length
                .filter(|size| *size <= MAX_FRAME)
                .ok_or_else(bad_frame)?;
            let mut body = vec![0; size];
            input.read_exact(&mut body)?;
            return Ok(Some(body));
        }
        if let Some((name, value)) = line.split_once(':')
            && name.eq_ignore_ascii_case("Content-Length")
        {
            if length.is_some() {
                return Err(bad_frame());
            }
            length = Some(value.trim().parse::<usize>().map_err(|_| bad_frame())?);
        }
    }
    Err(bad_frame())
}

fn bad_frame() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "Invalid runtime message frame.")
}

fn disconnected() -> Error {
    Error::Runtime("The runtime process disconnected.".into())
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use super::*;

    #[test]
    fn rejects_malformed_frames_and_accepts_multiple_lsp_messages() {
        let mut stream = Cursor::new(b"Content-Length: 2\r\n\r\n{}Content-Length: 4\r\n\r\nnull");
        assert_eq!(
            frame(&mut stream, Wire::ContentLength).unwrap().unwrap(),
            b"{}"
        );
        assert_eq!(
            frame(&mut stream, Wire::ContentLength).unwrap().unwrap(),
            b"null"
        );
        assert!(frame(&mut stream, Wire::ContentLength).unwrap().is_none());
        for input in [
            "Content-Length: 2\r\nContent-Length: 2\r\n\r\n{}",
            "Content-Length: 999999999\r\n\r\n{}",
            "Content-Length: 4\r\n\r\n{}",
            "Content-Type: application/json\r\n\r\n{}",
        ] {
            assert!(
                frame(&mut Cursor::new(input), Wire::ContentLength).is_err(),
                "{input}"
            );
        }
        assert!(frame(&mut Cursor::new("{}"), Wire::JsonRpcLines).is_err());
    }
}
